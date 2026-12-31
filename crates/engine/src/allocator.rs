//! A fast allocator for small objects, on top of the default one.
//!
//! The compiler allocates and frees a lot of small objects. As there is just one
//! thread, a list of free blocks for each size is enough to serve them.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::UnsafeCell;
use std::ptr::null_mut;

const STEP: usize = 16;
const MAX: usize = 1024;
const CHUNK: usize = 64 * 1024;

pub struct Allocator(UnsafeCell<State>);

struct State {
    free: [*mut u8; MAX / STEP + 1],
    /// The unused part of the current chunk.
    next: *mut u8,
    left: usize,
    /// The number of bytes in use.
    used: usize,
}

// There is only one thread.
unsafe impl Sync for Allocator {}

impl Allocator {
    pub const fn new() -> Self {
        let free = [null_mut(); MAX / STEP + 1];
        Self(UnsafeCell::new(State { free, next: null_mut(), left: 0, used: 0 }))
    }
}

impl Allocator {
    /// The number of bytes in use.
    pub fn used(&self) -> usize {
        unsafe { (*self.0.get()).used }
    }
}

/// The size in steps for layouts that this handles.
fn class(layout: Layout) -> Option<usize> {
    (layout.size() <= MAX && layout.align() <= STEP).then(|| layout.size().div_ceil(STEP))
}

unsafe impl GlobalAlloc for Allocator {
    #[inline]
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        unsafe {
            let state = &mut *self.0.get();
            state.used += layout.size();
            let Some(class) = class(layout) else { return System.alloc(layout) };
            let block = state.free[class];
            if !block.is_null() {
                state.free[class] = *block.cast::<*mut u8>();
                return block;
            }
            refill(state, class * STEP)
        }
    }

    #[inline]
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        unsafe {
            let state = &mut *self.0.get();
            state.used -= layout.size();
            let Some(class) = class(layout) else { return System.dealloc(ptr, layout) };
            *ptr.cast::<*mut u8>() = state.free[class];
            state.free[class] = ptr;
        }
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        unsafe {
            let new = Layout::from_size_align_unchecked(size, layout.align());
            match (class(layout), class(new)) {
                (None, None) => {
                    let state = &mut *self.0.get();
                    state.used = state.used - layout.size() + size;
                    return System.realloc(ptr, layout, size);
                }
                (a, b) if a == b => {
                    let state = &mut *self.0.get();
                    state.used = state.used - layout.size() + size;
                    return ptr;
                }
                _ => {}
            }
            let target = self.alloc(new);
            if !target.is_null() {
                target.copy_from_nonoverlapping(ptr, layout.size().min(size));
                self.dealloc(ptr, layout);
            }
            target
        }
    }
}

#[cold]
#[inline(never)]
unsafe fn refill(state: &mut State, size: usize) -> *mut u8 {
    unsafe {
        if state.left < size {
            // Whatever is left of the last chunk is lost, which is little.
            let chunk = System.alloc(Layout::from_size_align_unchecked(CHUNK, STEP));
            if chunk.is_null() {
                return chunk;
            }
            state.next = chunk;
            state.left = CHUNK;
        }
        let block = state.next;
        state.next = block.add(size);
        state.left -= size;
        block
    }
}
