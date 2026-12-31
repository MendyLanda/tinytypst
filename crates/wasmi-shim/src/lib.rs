//! The subset of wasmi's API that Typst uses, implemented on top of the host's
//! own WebAssembly engine.
//!
//! Typst runs plugins in an interpreter. In a browser that would mean shipping
//! an interpreter for WebAssembly inside of WebAssembly, next to an optimizing
//! compiler for it that is already there.

use std::cell::RefCell;
use std::fmt::{self, Debug, Display, Formatter};
use std::marker::PhantomData;
use std::rc::Rc;

mod parse;

#[link(wasm_import_module = "tiny")]
unsafe extern "C" {
    fn wasm_compile(ptr: *const u8, len: usize) -> i32;
    fn wasm_instantiate(module: i32) -> i32;
    fn wasm_call(inst: i32, name: *const u8, len: usize, args: *const i32, n: usize, out: *mut i32) -> i32;
    fn wasm_mem_size(inst: i32) -> u32;
    fn wasm_mem_grow(inst: i32, delta: u32) -> i32;
    fn wasm_mem_read(inst: i32, offset: usize, ptr: *mut u8, len: usize) -> i32;
    fn wasm_mem_write(inst: i32, offset: usize, ptr: *const u8, len: usize) -> i32;
    fn wasm_free(kind: i32, id: i32);
    fn wasm_error() -> usize;
    fn take_output(ptr: *mut u8);
}

fn last_error() -> Error {
    let mut buf = vec![0; unsafe { wasm_error() }];
    unsafe { take_output(buf.as_mut_ptr()) };
    Error(String::from_utf8_lossy(&buf).into_owned())
}

pub struct Error(String);

impl Display for Error {
    fn fmt(&self, f: &mut Formatter) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl Debug for Error {
    fn fmt(&self, f: &mut Formatter) -> fmt::Result {
        f.write_str(&self.0)
    }
}

#[derive(Default)]
pub struct Config(());

impl Config {
    pub fn wasm_relaxed_simd(&mut self, _: bool) -> &mut Self {
        self
    }
}

pub struct Engine(());

impl Engine {
    pub fn new(_: &Config) -> Self {
        Self(())
    }
}

#[derive(Debug, Copy, Clone, Eq, PartialEq)]
pub enum ValType {
    I32,
    I64,
    F32,
    F64,
    V128,
    FuncRef,
    ExternRef,
}

#[derive(Debug, Copy, Clone)]
pub enum Val {
    I32(i32),
    I64(i64),
}

#[derive(Debug, Clone, Default)]
pub struct FuncType {
    params: Vec<ValType>,
    results: Vec<ValType>,
}

impl FuncType {
    pub fn params(&self) -> &[ValType] {
        &self.params
    }

    pub fn results(&self) -> &[ValType] {
        &self.results
    }
}

#[derive(Debug, Clone)]
pub enum ExternType {
    Func(FuncType),
    Memory(()),
    Other,
}

struct ModuleInner {
    id: i32,
    exports: Vec<(String, ExternType)>,
}

impl Drop for ModuleInner {
    fn drop(&mut self) {
        unsafe { wasm_free(0, self.id) }
    }
}

pub struct Module(ModuleInner);

pub struct ExportType<'a>(&'a (String, ExternType));

impl<'a> ExportType<'a> {
    pub fn name(&self) -> &'a str {
        &self.0.0
    }

    pub fn ty(&self) -> &'a ExternType {
        &self.0.1
    }
}

impl Module {
    pub fn new(_: &Engine, bytes: &[u8]) -> Result<Self, Error> {
        let id = unsafe { wasm_compile(bytes.as_ptr(), bytes.len()) };
        if id == -2 {
            // The host refuses to compile modules of this size synchronously
            // and is doing it in the background.
            tinyres::miss("wasm");
            return Err(Error("module is still being compiled".into()));
        } else if id < 0 {
            return Err(last_error());
        }
        // The host already validated the module, so parsing can only fail for
        // proposals that the parser doesn't know.
        match parse::exports(bytes) {
            Some(exports) => Ok(Self(ModuleInner { id, exports })),
            None => {
                unsafe { wasm_free(0, id) };
                Err(Error("unsupported module".into()))
            }
        }
    }

    pub fn get_export(&self, name: &str) -> Option<ExternType> {
        self.0.exports.iter().find(|e| e.0 == name).map(|e| e.1.clone())
    }

    pub fn exports(&self) -> impl Iterator<Item = ExportType<'_>> {
        self.0.exports.iter().map(ExportType)
    }
}

type HostFn<T> = Box<dyn Fn(Caller<'_, T>, u32, u32) + Send + Sync>;

/// Conversion of host functions with one or two parameters.
pub trait IntoHostFn<T, Marker> {
    fn into_host_fn(self) -> HostFn<T>;
}

impl<T, F> IntoHostFn<T, (u32,)> for F
where
    F: Fn(Caller<'_, T>, u32) + Send + Sync + 'static,
{
    fn into_host_fn(self) -> HostFn<T> {
        Box::new(move |caller, a, _| self(caller, a))
    }
}

impl<T, F> IntoHostFn<T, (u32, u32)> for F
where
    F: Fn(Caller<'_, T>, u32, u32) + Send + Sync + 'static,
{
    fn into_host_fn(self) -> HostFn<T> {
        Box::new(self)
    }
}

pub struct Linker<T> {
    engine: Engine,
    // The host maps imports to the index at which they were defined. There are
    // only the two functions of Typst's plugin protocol.
    funcs: Vec<HostFn<T>>,
}

impl<T> Linker<T> {
    pub fn new(_: &Engine) -> Self {
        Self { engine: Engine(()), funcs: vec![] }
    }

    pub fn engine(&self) -> &Engine {
        &self.engine
    }

    pub fn func_wrap<M>(
        &mut self,
        _module: &str,
        name: &str,
        func: impl IntoHostFn<T, M>,
    ) -> Result<&mut Self, Error> {
        let expected = [
            "wasm_minimal_protocol_send_result_to_host",
            "wasm_minimal_protocol_write_args_to_buffer",
        ];
        assert_eq!(expected.get(self.funcs.len()), Some(&name));
        self.funcs.push(func.into_host_fn());
        Ok(self)
    }

    pub fn instantiate_and_start(
        &self,
        store: &mut Store<T>,
        module: &Module,
    ) -> Result<Instance, Error> {
        store.funcs = &raw const self.funcs;
        let id = enter(store, -1, || unsafe { wasm_instantiate(module.0.id) });
        if id < 0 {
            return Err(last_error());
        }
        Ok(Instance {
            id,
            exports: module.0.exports.clone().into(),
            _guard: InstanceGuard(id).into(),
            _not_sync: PhantomData,
        })
    }
}

pub struct Store<T> {
    data: T,
    /// Points into the linker. Typst keeps it alive in an `Arc` next to all
    /// the instances.
    funcs: *const Vec<HostFn<T>>,
}

// There is only one thread.
unsafe impl<T> Send for Store<T> {}
unsafe impl<T> Sync for Store<T> {}

impl<T> Store<T> {
    pub fn new(_: &Engine, data: T) -> Self {
        Self { data, funcs: std::ptr::null() }
    }

    pub fn data_mut(&mut self) -> &mut T {
        &mut self.data
    }
}

pub struct Caller<'a, T> {
    data: &'a mut T,
    inst: i32,
}

impl<T> Caller<'_, T> {
    pub fn get_export(&self, name: &str) -> Option<Extern> {
        (name == "memory").then_some(Extern::Memory(Memory(self.inst)))
    }

    pub fn data_mut(&mut self) -> &mut T {
        self.data
    }
}

type Callback = Box<dyn FnMut(u32, u32, u32)>;

thread_local! {
    /// Handlers for calls from plugins to the host, for the plugin calls that
    /// are currently on the stack.
    static ACTIVE: RefCell<Vec<Rc<RefCell<Callback>>>> = const { RefCell::new(vec![]) };
}

/// Run a call into a plugin with its host functions available.
fn enter<T>(store: &mut Store<T>, inst: i32, f: impl FnOnce() -> i32) -> i32 {
    let data = &raw mut store.data;
    let funcs = store.funcs;
    let callback: Box<dyn FnMut(u32, u32, u32) + '_> =
        // Safety: The callback is only invoked during `f`, while `store` is
        // mutably borrowed, but not otherwise used.
        Box::new(move |i, a, b| unsafe {
            (&(*funcs))[i as usize](Caller { data: &mut *data, inst }, a, b)
        });
    // Safety: The callback is removed again before this function returns.
    let callback = unsafe {
        std::mem::transmute::<Box<dyn FnMut(u32, u32, u32) + '_>, Callback>(callback)
    };
    ACTIVE.with(|a| a.borrow_mut().push(Rc::new(RefCell::new(callback))));
    let result = f();
    ACTIVE.with(|a| a.borrow_mut().pop());
    result
}

/// Called by the host when a plugin calls an imported function.
#[unsafe(no_mangle)]
extern "C" fn wasm_callback(index: u32, a: u32, b: u32) {
    let callback = ACTIVE.with(|active| active.borrow().last().cloned());
    if let Some(callback) = callback {
        (callback.borrow_mut())(index, a, b);
    }
}

struct InstanceGuard(i32);

impl Drop for InstanceGuard {
    fn drop(&mut self) {
        unsafe { wasm_free(1, self.0) }
    }
}

pub struct Instance {
    id: i32,
    exports: Box<[(String, ExternType)]>,
    _guard: Box<InstanceGuard>,
    _not_sync: PhantomData<()>,
}

pub enum Extern {
    Func(Func),
    Memory(Memory),
}

impl Extern {
    pub fn into_func(self) -> Option<Func> {
        match self {
            Self::Func(v) => Some(v),
            _ => None,
        }
    }

    pub fn into_memory(self) -> Option<Memory> {
        match self {
            Self::Memory(v) => Some(v),
            _ => None,
        }
    }
}

impl Instance {
    pub fn get_export<T>(&self, _: &Store<T>, name: &str) -> Option<Extern> {
        let (name, ty) = self.exports.iter().find(|e| e.0 == name)?;
        Some(match ty {
            ExternType::Func(ty) => {
                Extern::Func(Func { inst: self.id, name: name.clone(), ty: ty.clone() })
            }
            ExternType::Memory(()) => Extern::Memory(Memory(self.id)),
            ExternType::Other => return None,
        })
    }
}

pub struct Func {
    inst: i32,
    name: String,
    ty: FuncType,
}

impl Func {
    pub fn ty<T>(&self, _: &Store<T>) -> FuncType {
        self.ty.clone()
    }

    pub fn call<T>(
        &self,
        store: &mut Store<T>,
        args: &[Val],
        out: &mut [Val],
    ) -> Result<(), Error> {
        let args: Vec<i32> =
            args.iter().map(|v| if let Val::I32(v) = v { *v } else { 0 }).collect();
        let mut code = 0;
        let status = enter(store, self.inst, || unsafe {
            wasm_call(
                self.inst,
                self.name.as_ptr(),
                self.name.len(),
                args.as_ptr(),
                args.len(),
                &mut code,
            )
        });
        if status < 0 {
            return Err(last_error());
        }
        out[0] = Val::I32(code);
        Ok(())
    }
}

#[derive(Debug)]
pub struct MemoryError(());

#[derive(Copy, Clone)]
pub struct Memory(i32);

impl Memory {
    pub fn size<T>(&self, _: &Store<T>) -> u64 {
        unsafe { wasm_mem_size(self.0) as u64 }
    }

    pub fn grow<T>(&self, _: &mut Store<T>, delta: u64) -> Result<(), MemoryError> {
        ok(unsafe { wasm_mem_grow(self.0, delta as u32) })
    }

    pub fn read<C>(&self, _: C, offset: usize, buf: &mut [u8]) -> Result<(), MemoryError> {
        ok(unsafe { wasm_mem_read(self.0, offset, buf.as_mut_ptr(), buf.len()) })
    }

    pub fn write<C>(&self, _: C, offset: usize, buf: &[u8]) -> Result<(), MemoryError> {
        ok(unsafe { wasm_mem_write(self.0, offset, buf.as_ptr(), buf.len()) })
    }
}

fn ok(status: i32) -> Result<(), MemoryError> {
    if status == 0 { Ok(()) } else { Err(MemoryError(())) }
}
