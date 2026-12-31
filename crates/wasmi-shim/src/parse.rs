//! Extracts the exports and their types from a module. JavaScript's reflection
//! API doesn't expose function signatures in all browsers.

use crate::{ExternType, FuncType, ValType};

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn byte(&mut self) -> Option<u8> {
        let (&b, rest) = self.0.split_first()?;
        self.0 = rest;
        Some(b)
    }

    /// An unsigned LEB128 number.
    fn num(&mut self) -> Option<u64> {
        let (mut value, mut shift) = (0, 0);
        loop {
            let b = self.byte()?;
            value |= u64::from(b & 0x7f).checked_shl(shift)?;
            shift += 7;
            if b < 0x80 {
                return Some(value);
            }
        }
    }

    fn bytes(&mut self) -> Option<&'a [u8]> {
        let len = self.num()? as usize;
        let (head, rest) = self.0.split_at_checked(len)?;
        self.0 = rest;
        Some(head)
    }

    fn limits(&mut self) -> Option<()> {
        let flags = self.byte()?;
        self.num()?;
        if flags & 1 != 0 {
            self.num()?;
        }
        Some(())
    }

    fn val_type(&mut self) -> Option<ValType> {
        Some(match self.byte()? {
            0x7f => ValType::I32,
            0x7e => ValType::I64,
            0x7d => ValType::F32,
            0x7c => ValType::F64,
            0x7b => ValType::V128,
            0x70 => ValType::FuncRef,
            0x6f => ValType::ExternRef,
            _ => return None,
        })
    }

    fn val_types(&mut self) -> Option<Vec<ValType>> {
        (0..self.num()?).map(|_| self.val_type()).collect()
    }
}

pub fn exports(bytes: &[u8]) -> Option<Vec<(String, ExternType)>> {
    let mut r = Reader(bytes.get(8..)?);
    let mut types = vec![];
    let mut funcs = vec![];
    let mut exports = vec![];
    while !r.0.is_empty() {
        let id = r.byte()?;
        let mut s = Reader(r.bytes()?);
        match id {
            1 => {
                for _ in 0..s.num()? {
                    if s.byte()? != 0x60 {
                        return None;
                    }
                    types.push(FuncType { params: s.val_types()?, results: s.val_types()? });
                }
            }
            2 => {
                for _ in 0..s.num()? {
                    s.bytes()?;
                    s.bytes()?;
                    match s.byte()? {
                        0 => funcs.push(s.num()? as usize),
                        1 => {
                            s.val_type()?;
                            s.limits()?;
                        }
                        2 => s.limits()?,
                        3 => {
                            s.val_type()?;
                            s.byte()?;
                        }
                        _ => return None,
                    }
                }
            }
            3 => {
                for _ in 0..s.num()? {
                    funcs.push(s.num()? as usize);
                }
            }
            7 => {
                for _ in 0..s.num()? {
                    let name = std::str::from_utf8(s.bytes()?).ok()?.to_string();
                    let kind = s.byte()?;
                    let index = s.num()? as usize;
                    let ty = match kind {
                        0 => ExternType::Func(types.get(*funcs.get(index)?)?.clone()),
                        2 => ExternType::Memory(()),
                        _ => ExternType::Other,
                    };
                    exports.push((name, ty));
                }
            }
            _ => {}
        }
    }
    Some(exports)
}
