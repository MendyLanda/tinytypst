// Tests the compiler in a worker, in all browsers: node test/client.js
import { createRequire } from 'node:module';
import { serve } from './browser.js';

const require = createRequire(process.env.PLAYWRIGHT_DIR ? `${process.env.PLAYWRIGHT_DIR}/` : import.meta.url);
const playwright = require('playwright');
// The second one is another origin.
const [server, other] = await Promise.all([serve(), serve()]);
const origin = (s) => `http://127.0.0.1:${s.address().port}`;

/** Runs in the page. */
async function test({ other, compress }) {
  const { TypstWorker } = await import('/dist/client.js');
  const equal = (a, b, what) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: ${JSON.stringify(a)} instead of ${JSON.stringify(b)}`);
  };
  const rejects = async (promise, pattern) => {
    const error = await promise.then(() => null, (e) => e);
    if (!error || !pattern.test(`${error.name}: ${error.message}`)) throw new Error(`expected ${pattern}, got ${error}`);
    return error;
  };
  const passed = [];
  const step = async (name, f) => {
    await f().catch((e) => {
      throw new Error(`${name}: ${e.message}`);
    });
    passed.push(name);
  };

  const asked = [];
  const typst = new TypstWorker({
    files: { 'base.txt': 'base' },
    inputs: { a: '1' },
    html: true,
    readFile: async (path) => (asked.push(path), path === '/late.txt' ? new Blob(['late']) : path === '/fail.txt' ? Promise.reject(new Error('no access')) : null),
    loadPackage: async (spec) => (spec === '@preview/demo:0.1.0' ? new Response(new Blob([new Uint8Array(compress)])) : null),
  });
  await step('files, inputs, and callbacks', async () => {
    const source = `#import "@preview/demo:0.1.0": hello
#assert.eq((read("base.txt"), read("late.txt"), json("d.json").x, read("b.txt"), sys.inputs), ("base", "late", 1, "blob", (a: "1", b: "2")))
#hello`;
    const { ok, diagnostics, pages } = await typst.compile(source, { files: { 'd.json': { x: 1 }, 'b.txt': new File(['blob'], 'x') }, inputs: { b: '2' } });
    equal([ok, diagnostics, pages.length], [true, [], 1], 'result');
    equal(asked, ['/late.txt'], 'asked');
    equal((await typst.compile('#read("d.json")')).diagnostics.length, 1, 'errors');
    await rejects(typst.compile('#read("fail.txt")'), /no access/);
  });
  await step('documents stay usable', async () => {
    const old = await typst.compile('#set page(width: 50pt)\nOld');
    const svg = old.pages[0].svg();
    const expected = (await old.pdf()).length;
    await typst.compile('New');
    equal(old.pages[0].svg(), svg, 'svg');
    equal([old.pages[0].width, (await old.pdf()).length], [50, expected], 'pdf');
    const broken = await typst.compile('#nope');
    equal(broken.diagnostics[0].column, 2, 'column');
    equal((await rejects(broken.pdf(), /unknown variable/)).diagnostics.length, 1, 'diagnostics');
  });
  await step('HTML', async () => {
    if (!/<h2>T<\/h2>/.test((await typst.compileHtml('= T')).html)) throw new Error('no heading');
  });
  await step('aborting', async () => {
    const controllers = [0, 1, 2].map(() => new AbortController());
    const results = controllers.map(({ signal }, i) => typst.compile(`${i}`, { signal }));
    controllers[1].abort();
    await rejects(results[1], /AbortError/);
    equal([(await results[0]).ok, (await results[2]).ok], [true, true], 'others');
  });
  await step('fonts', async () => {
    const url = '/dist/packs/font/NewCM10-Italic.otf';
    await typst.addFont(url);
    await typst.addFont(new Blob([await (await fetch(url)).arrayBuffer()]));
    await rejects(typst.addFont('/nothing.otf'), /404/);
  });
  await step('stopping and starting again', async () => {
    const waiting = typst.compile('x');
    const old = await waiting;
    const running = typst.compile('#lorem(9000)');
    await new Promise((resolve) => setTimeout(resolve, 5));
    typst.terminate();
    await rejects(running, /stopped/);
    await rejects(old.pdf(), /stopped/);
    await rejects(typst.compile('x'), /404/); // The font from before is still wanted
  });
  await step('another origin', async () => {
    const remote = new TypstWorker({ assets: `${other}/dist/` });
    await remote.preload('$x$');
    equal((await remote.compile('$x$')).ok, true, 'ok');
    await remote.ready({ pdf: true });
    remote.terminate();
  });
  await step('failing to start, with a relative URL', async () => {
    const missing = new TypstWorker({ assets: 'nowhere' });
    await rejects(missing.compile('x'), /failed to run .*\/worker\.js/);
    await rejects(missing.compile('x'), /failed to run .*\/worker\.js/);
    equal((await new TypstWorker({ assets: '../dist/' }).compile('x')).ok, true, 'ok');
  });
  return passed;
}

function archive() {
  const files = {
    'typst.toml': '[package]\nname = "demo"\nversion = "0.1.0"\nentrypoint = "lib.typ"\nauthors = ["A <a@b.c>"]\nlicense = "MIT"\ndescription = "D"',
    'lib.typ': '#let hello = [Hello]',
  };
  const blocks = Object.entries(files).flatMap(([name, text]) => {
    const header = Buffer.alloc(512);
    header.write(name, 0);
    header.write(text.length.toString(8).padStart(11, '0'), 124);
    header.write('0', 156);
    header.write('ustar', 257);
    return [header, Buffer.from(text), Buffer.alloc((512 - (text.length % 512)) % 512)];
  });
  return require('node:zlib').gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}

await Promise.all(
  ['chromium', 'firefox', 'webkit'].map(async (name) => {
    const browser = await playwright[name].launch();
    try {
      const page = await browser.newPage();
      await page.goto(`${origin(server)}/demo/index.html`);
      const passed = await page.evaluate(test, { other: origin(other), compress: [...archive()] });
      console.log(`${name}: ok (${passed.join('; ')})`);
    } catch (e) {
      console.log(`${name}: FAILED ${e.message}`);
      process.exitCode = 1;
    } finally {
      await browser.close();
    }
  }),
);
server.close();
other.close();
