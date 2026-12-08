//! Flash LSO byte ranges and AMF reference tables. Untouched data is copied verbatim.
use std::collections::HashMap;
use std::ops::Range;
use std::sync::Arc;

pub const MAX_BYTES: usize = 32 * 1024 * 1024;
const MAX_FIELDS: usize = 200_000;
const MAX_DEPTH: usize = 64;
type Result<T> = std::result::Result<T, String>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Kind {
    Number,
    Integer,
    Boolean,
    String,
    Date,
    Xml,
    Bytes,
    Null,
    Undefined,
    Object,
    Array,
    Vector,
    Dictionary,
    Entry,
    Reference,
    Unsupported,
}

impl Kind {
    pub fn label(self) -> &'static str {
        match self {
            Self::Number => "数字",
            Self::Integer => "整数",
            Self::Boolean => "布尔值",
            Self::String => "字符串",
            Self::Date => "日期",
            Self::Xml => "XML",
            Self::Bytes => "字节数组",
            Self::Null => "null",
            Self::Undefined => "undefined",
            Self::Object => "对象",
            Self::Array => "数组",
            Self::Vector => "向量",
            Self::Dictionary => "字典",
            Self::Entry => "键值对",
            Self::Reference => "引用",
            Self::Unsupported => "保留类型",
        }
    }

    pub fn has_input(self) -> bool {
        matches!(
            self,
            Self::Number
                | Self::Integer
                | Self::Boolean
                | Self::String
                | Self::Date
                | Self::Xml
                | Self::Bytes
        )
    }

    fn complex(self) -> bool {
        matches!(self, Self::Object | Self::Array | Self::Xml | Self::Date)
    }
}

const TYPES: &[Kind] = &[
    Kind::Number,
    Kind::Integer,
    Kind::Boolean,
    Kind::String,
    Kind::Date,
    Kind::Xml,
    Kind::Bytes,
    Kind::Null,
    Kind::Undefined,
    Kind::Object,
    Kind::Array,
];

#[derive(Debug, Clone)]
pub enum Value {
    None,
    Number(f64),
    Integer(i64),
    Boolean(bool),
    Text(Arc<str>),
    Bytes(Range<usize>),
    Reference { index: usize, target: Option<usize> },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Slot {
    Root,
    Named,
    Dense,
    Fixed,
    Vector,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Scalar {
    Float,
    I29,
    I32,
    U32,
    Bool0,
    Bool3,
    Str0,
    Str3,
    Text32,
    Text3,
    Bytes3,
}

#[derive(Debug, Clone)]
struct Edit {
    span: Range<usize>,
    format: Scalar,
}

#[derive(Debug)]
pub struct Field {
    pub name: Arc<str>,
    pub parent: Option<usize>,
    pub children: Option<Vec<usize>>,
    pub kind: Kind,
    pub value: Value,
    pub detail: String,
    version: u8,
    embedded: bool,
    span: Range<usize>,
    entry: Range<usize>,
    slot: Slot,
    edit: Option<Edit>,
    named_end: Option<usize>,
    dense: Option<(Range<usize>, usize)>,
    raw_vector: bool,
}

impl Field {
    fn new(
        name: Arc<str>,
        parent: Option<usize>,
        version: u8,
        start: usize,
        entry: usize,
        slot: Slot,
    ) -> Self {
        Self {
            name,
            parent,
            children: None,
            kind: Kind::Undefined,
            value: Value::None,
            detail: String::new(),
            version,
            embedded: false,
            span: start..start,
            entry: entry..start,
            slot,
            edit: None,
            named_end: None,
            dense: None,
            raw_vector: false,
        }
    }

    fn version(&self) -> u8 {
        if self.embedded {
            3
        } else {
            self.version
        }
    }
    pub fn can_delete(&self) -> bool {
        matches!(self.slot, Slot::Root | Slot::Named | Slot::Dense)
    }
    pub fn can_add(&self) -> bool {
        self.named_end.is_some() || self.dense.is_some()
    }
    pub fn is_dense(&self) -> bool {
        self.slot == Slot::Dense
    }
}

#[derive(Clone)]
struct Trait {
    class: Arc<str>,
    names: Vec<Arc<str>>,
    flags: u32,
}

#[derive(Clone)]
enum Token {
    String {
        span: Range<usize>,
        text: Arc<str>,
        field: Option<usize>,
    },
    Object {
        at: usize,
        target: usize,
    },
    ObjectRef {
        span: Range<usize>,
        target: usize,
    },
    Trait {
        at: usize,
        target: usize,
    },
    TraitRef {
        span: Range<usize>,
        target: usize,
    },
}

impl Token {
    fn at(&self) -> usize {
        match self {
            Self::Object { at, .. } | Self::Trait { at, .. } => *at,
            Self::String { span, .. }
            | Self::ObjectRef { span, .. }
            | Self::TraitRef { span, .. } => span.start,
        }
    }
}

pub struct Sol {
    pub name: String,
    pub version: u8,
    pub size_mismatch: bool,
    pub bytes: Vec<u8>,
    pub fields: Vec<Field>,
    pub roots: Vec<usize>,
    root_end: usize,
    tokens: Vec<Token>,
}

struct Reader<'a> {
    bytes: &'a [u8],
    pos: usize,
    fields: Vec<Field>,
    tokens: Vec<Token>,
    strings: Vec<Arc<str>>,
    objects: Vec<usize>,
    traits: Vec<Trait>,
}

impl<'a> Reader<'a> {
    fn error(&self, msg: &str) -> String {
        format!("{msg}（位置 0x{:X}）", self.pos)
    }

    fn read(&mut self, n: usize) -> Result<&'a [u8]> {
        let end = self
            .pos
            .checked_add(n)
            .ok_or_else(|| self.error("存档数据长度无效"))?;
        let value = self
            .bytes
            .get(self.pos..end)
            .ok_or_else(|| self.error("存档数据不完整"))?;
        self.pos = end;
        Ok(value)
    }

    fn byte(&mut self) -> Result<u8> {
        Ok(self.read(1)?[0])
    }
    fn u16(&mut self) -> Result<usize> {
        Ok(u16::from_be_bytes(self.read(2)?.try_into().unwrap()) as usize)
    }
    fn u32(&mut self) -> Result<u32> {
        Ok(u32::from_be_bytes(self.read(4)?.try_into().unwrap()))
    }
    fn f64(&mut self) -> Result<f64> {
        Ok(f64::from_be_bytes(self.read(8)?.try_into().unwrap()))
    }
    fn text(&mut self, n: usize) -> Result<Arc<str>> {
        let s = std::str::from_utf8(self.read(n)?)
            .map_err(|_| self.error("存档包含无效的 UTF-8 字符"))?;
        Ok(Arc::from(s))
    }
    fn short_text(&mut self) -> Result<Arc<str>> {
        let n = self.u16()?;
        self.text(n)
    }

    fn expect(&mut self, bytes: &[u8], message: &str) -> Result<()> {
        if self.read(bytes.len())? != bytes {
            return Err(self.error(message));
        }
        Ok(())
    }

    fn u29(&mut self) -> Result<u32> {
        let mut value = 0;
        for _ in 0..3 {
            let b = self.byte()?;
            value = (value << 7) | u32::from(b & 127);
            if b < 128 {
                return Ok(value);
            }
        }
        Ok((value << 8) | u32::from(self.byte()?))
    }

    fn string3(&mut self, field: Option<usize>) -> Result<(usize, Arc<str>)> {
        let start = self.pos;
        let header = self.u29()?;
        let index = (header >> 1) as usize;
        let text = if header & 1 == 1 {
            let text = self.text(index)?;
            if !text.is_empty() {
                self.strings.push(text.clone());
            }
            text
        } else {
            self.strings
                .get(index)
                .cloned()
                .ok_or_else(|| self.error("无效的 AMF3 字符串引用"))?
        };
        self.tokens.push(Token::String {
            span: start..self.pos,
            text: text.clone(),
            field,
        });
        Ok((start, text))
    }

    fn check_count(&self, count: usize, width: usize) -> Result<()> {
        if count > MAX_FIELDS || count > (self.bytes.len() - self.pos) / width {
            return Err(self.error("容器字段数超过上限或文件范围"));
        }
        Ok(())
    }

    fn allocate(&mut self, field: Field, depth: usize) -> Result<usize> {
        if depth > MAX_DEPTH {
            return Err(self.error("存档嵌套超过 64 层"));
        }
        let id = self.fields.len();
        if id >= MAX_FIELDS {
            return Err(self.error("存档字段超过 200,000 个"));
        }
        self.fields.push(field);
        Ok(id)
    }

    fn member(
        &mut self,
        name: Arc<str>,
        parent: Option<usize>,
        version: u8,
        depth: usize,
        entry: usize,
        slot: Slot,
    ) -> Result<usize> {
        let id = self.allocate(
            Field::new(name, parent, version, self.pos, entry, slot),
            depth,
        )?;
        if version == 0 {
            self.value0(id, depth + 1)?;
        } else {
            self.value3(id, depth + 1)?;
        }
        self.fields[id].span.end = self.pos;
        self.fields[id].entry.end = self.pos;
        Ok(id)
    }

    fn set_value(&mut self, id: usize, kind: Kind, value: Value, format: Scalar, start: usize) {
        let field = &mut self.fields[id];
        field.kind = kind;
        field.value = value;
        field.edit = Some(Edit {
            span: start..self.pos,
            format,
        });
    }

    fn float(&mut self, id: usize, kind: Kind) -> Result<()> {
        let start = self.pos;
        let value = self.f64()?;
        self.set_value(id, kind, Value::Number(value), Scalar::Float, start);
        Ok(())
    }

    fn named_children(&mut self, id: usize, version: u8, depth: usize) -> Result<Vec<usize>> {
        let mut children = Vec::new();
        loop {
            let start = self.pos;
            let name = if version == 0 {
                let n = self.u16()?;
                if n == 0 && self.bytes.get(self.pos) == Some(&9) {
                    self.pos += 1;
                    self.fields[id].named_end = Some(start);
                    return Ok(children);
                }
                self.text(n)?
            } else {
                let (_, name) = self.string3(None)?;
                if name.is_empty() {
                    self.fields[id].named_end = Some(start);
                    return Ok(children);
                }
                name
            };
            children.push(self.member(name, Some(id), version, depth, start, Slot::Named)?);
        }
    }

    fn dense_children(
        &mut self,
        id: usize,
        version: u8,
        depth: usize,
        count: usize,
    ) -> Result<Vec<usize>> {
        self.check_count(count, 1)?;
        (0..count)
            .map(|index| {
                self.member(
                    Arc::from(index.to_string()),
                    Some(id),
                    version,
                    depth,
                    self.pos,
                    Slot::Dense,
                )
            })
            .collect()
    }

    fn value0(&mut self, id: usize, depth: usize) -> Result<()> {
        let marker = self.byte()?;
        let start = self.pos;
        match marker {
            0 => self.float(id, Kind::Number)?,
            1 => {
                let flag = self.byte()? != 0;
                self.set_value(
                    id,
                    Kind::Boolean,
                    Value::Boolean(flag),
                    Scalar::Bool0,
                    start,
                );
            }
            2 | 12 => {
                let n = if marker == 2 {
                    self.u16()?
                } else {
                    self.u32()? as usize
                };
                let text = self.text(n)?;
                self.set_value(id, Kind::String, Value::Text(text), Scalar::Str0, start - 1);
            }
            3 | 8 | 16 => {
                self.fields[id].kind = if marker == 8 {
                    Kind::Array
                } else {
                    Kind::Object
                };
                if marker == 8 {
                    self.u32()?;
                }
                if marker == 16 {
                    self.fields[id].detail = self.short_text()?.to_string();
                }
                self.fields[id].children = Some(self.named_children(id, 0, depth)?);
            }
            5 => self.fields[id].kind = Kind::Null,
            6 => self.fields[id].kind = Kind::Undefined,
            7 => {
                self.fields[id].kind = Kind::Reference;
                self.fields[id].value = Value::Reference {
                    index: self.u16()?,
                    target: None,
                };
            }
            10 => {
                let count = self.u32()? as usize;
                self.fields[id].kind = Kind::Array;
                self.fields[id].dense = Some((start..self.pos, count));
                self.fields[id].children = Some(self.dense_children(id, 0, depth, count)?);
            }
            11 => {
                self.float(id, Kind::Date)?;
                self.u16()?;
            }
            13 => self.fields[id].kind = Kind::Unsupported,
            15 => {
                let n = self.u32()? as usize;
                let text = self.text(n)?;
                self.set_value(id, Kind::Xml, Value::Text(text), Scalar::Text32, start);
            }
            17 => {
                self.fields[id].embedded = true;
                self.value3(id, depth)?;
            }
            _ => return Err(self.error(&format!("无法识别的 AMF0 类型 0x{marker:X}"))),
        }
        Ok(())
    }

    fn value3(&mut self, id: usize, depth: usize) -> Result<()> {
        let marker = self.byte()?;
        let start = self.pos;
        match marker {
            0 => self.fields[id].kind = Kind::Undefined,
            1 => self.fields[id].kind = Kind::Null,
            2 | 3 => self.set_value(
                id,
                Kind::Boolean,
                Value::Boolean(marker == 3),
                Scalar::Bool3,
                start - 1,
            ),
            4 => {
                let value = (self.u29()? << 3) as i32 >> 3;
                self.set_value(
                    id,
                    Kind::Integer,
                    Value::Integer(i64::from(value)),
                    Scalar::I29,
                    start,
                );
            }
            5 => self.float(id, Kind::Number)?,
            6 => {
                let (_, text) = self.string3(Some(id))?;
                self.set_value(id, Kind::String, Value::Text(text), Scalar::Str3, start);
            }
            7..=17 => self.complex3(id, marker, start, depth)?,
            _ => return Err(self.error(&format!("无法识别的 AMF3 类型 0x{marker:X}"))),
        }
        Ok(())
    }

    fn complex3(&mut self, id: usize, marker: u8, start: usize, depth: usize) -> Result<()> {
        let header = self.u29()?;
        let end = self.pos;
        let n = (header >> 1) as usize;
        if header & 1 == 0 {
            let target = *self
                .objects
                .get(n)
                .ok_or_else(|| self.error("无效的 AMF3 对象引用"))?;
            let field = &mut self.fields[id];
            field.kind = Kind::Reference;
            field.value = Value::Reference {
                index: n,
                target: Some(target),
            };
            self.tokens.push(Token::ObjectRef {
                span: start..end,
                target,
            });
            return Ok(());
        }
        self.objects.push(id);
        self.tokens.push(Token::Object {
            at: self.fields[id].span.start,
            target: id,
        });
        match marker {
            7 | 11 => {
                let text = self.text(n)?;
                self.set_value(id, Kind::Xml, Value::Text(text), Scalar::Text3, start);
            }
            8 => self.float(id, Kind::Date)?,
            9 => {
                let mut children = self.named_children(id, 3, depth)?;
                children.extend(self.dense_children(id, 3, depth, n)?);
                self.fields[id].kind = Kind::Array;
                self.fields[id].dense = Some((start..end, n));
                self.fields[id].children = Some(children);
            }
            10 => self.object3(id, header, start, end, depth)?,
            12 => {
                self.read(n)?;
                self.set_value(
                    id,
                    Kind::Bytes,
                    Value::Bytes(end..self.pos),
                    Scalar::Bytes3,
                    start,
                );
            }
            13..=16 => self.vector3(id, marker, n, depth)?,
            17 => {
                self.fields[id].kind = Kind::Dictionary;
                if self.byte()? != 0 {
                    self.fields[id].detail = "弱键".into();
                }
                self.check_count(n, 2)?;
                let mut entries = Vec::new();
                for index in 0..n {
                    let entry = self.allocate(
                        Field::new(
                            Arc::from(index.to_string()),
                            Some(id),
                            3,
                            self.pos,
                            self.pos,
                            Slot::Fixed,
                        ),
                        depth,
                    )?;
                    self.fields[entry].kind = Kind::Entry;
                    let key = self.member(
                        Arc::from("key"),
                        Some(entry),
                        3,
                        depth + 1,
                        self.pos,
                        Slot::Fixed,
                    )?;
                    let value = self.member(
                        Arc::from("value"),
                        Some(entry),
                        3,
                        depth + 1,
                        self.pos,
                        Slot::Fixed,
                    )?;
                    self.fields[entry].children = Some(vec![key, value]);
                    entries.push(entry);
                }
                self.fields[id].children = Some(entries);
            }
            _ => unreachable!(),
        }
        Ok(())
    }

    fn object3(
        &mut self,
        id: usize,
        header: u32,
        start: usize,
        end: usize,
        depth: usize,
    ) -> Result<()> {
        let trait_info = if header & 2 != 0 {
            let (_, class) = self.string3(None)?;
            let count = (header >> 4) as usize;
            self.check_count(count, 1)?;
            let names = (0..count)
                .map(|_| self.string3(None).map(|(_, name)| name))
                .collect::<Result<_>>()?;
            let info = Trait {
                class,
                names,
                flags: header,
            };
            self.tokens.push(Token::Trait {
                at: start,
                target: self.traits.len(),
            });
            self.traits.push(info.clone());
            info
        } else {
            let target = (header >> 2) as usize;
            let info = self
                .traits
                .get(target)
                .cloned()
                .ok_or_else(|| self.error("无效的 AMF3 类定义引用"))?;
            self.tokens.push(Token::TraitRef {
                span: start..end,
                target,
            });
            info
        };
        self.fields[id].kind = Kind::Object;
        self.fields[id].detail = trait_info.class.to_string();
        let mut children = Vec::new();
        if trait_info.flags & 4 != 0 {
            if !matches!(
                trait_info.class.as_ref(),
                "flex.messaging.io.ArrayCollection"
                    | "flex.messaging.io.ObjectProxy"
                    | "flex.messaging.io.ManagedObjectProxy"
            ) {
                return Err(self.error(&format!(
                    "不支持由游戏自定义序列化的类 {}",
                    trait_info.class
                )));
            }
            children.push(self.member(
                Arc::from("source"),
                Some(id),
                3,
                depth,
                self.pos,
                Slot::Fixed,
            )?);
        } else {
            for name in trait_info.names {
                children.push(self.member(name, Some(id), 3, depth, self.pos, Slot::Fixed)?);
            }
            if trait_info.flags & 8 != 0 {
                children.extend(self.named_children(id, 3, depth)?);
            }
        }
        self.fields[id].children = Some(children);
        Ok(())
    }

    fn vector3(&mut self, id: usize, marker: u8, count: usize, depth: usize) -> Result<()> {
        let fixed = self.byte()? != 0;
        let class = if marker == 16 {
            self.string3(None)?.1
        } else {
            Arc::from(["int", "uint", "Number"][(marker - 13) as usize])
        };
        self.fields[id].kind = Kind::Vector;
        self.fields[id].detail = format!(
            "Vector.<{}>{}",
            if class.is_empty() { "*" } else { &class },
            if fixed { " · 定长" } else { "" }
        );
        self.check_count(
            count,
            match marker {
                15 => 8,
                16 => 1,
                _ => 4,
            },
        )?;
        let mut children = Vec::new();
        for index in 0..count {
            let name = Arc::from(index.to_string());
            let start = self.pos;
            let child = if marker == 16 {
                self.member(name, Some(id), 3, depth, start, Slot::Vector)?
            } else {
                let child = self.allocate(
                    Field::new(name, Some(id), 3, start, start, Slot::Vector),
                    depth,
                )?;
                self.fields[child].raw_vector = true;
                if marker == 15 {
                    self.float(child, Kind::Number)?;
                } else {
                    let value = self.u32()?;
                    let (value, format) = if marker == 13 {
                        (i64::from(value as i32), Scalar::I32)
                    } else {
                        (i64::from(value), Scalar::U32)
                    };
                    self.set_value(child, Kind::Integer, Value::Integer(value), format, start);
                }
                child
            };
            children.push(child);
        }
        self.fields[id].children = Some(children);
        Ok(())
    }

    fn is_amf0_trailer(&self) -> bool {
        let rest = &self.bytes[self.pos..];
        if rest.len() < 8 || rest[..2] != [0, 255] {
            return false;
        }
        let n = u32::from_be_bytes(rest[2..6].try_into().unwrap()) as usize;
        n == rest.len() - 6
            && usize::from(u16::from_be_bytes(rest[6..8].try_into().unwrap())) == n - 2
    }
}

impl Sol {
    pub fn parse(bytes: Vec<u8>) -> Result<Self> {
        if bytes.len() > MAX_BYTES {
            return Err("存档超过 32 MB 上限".into());
        }
        let mut r = Reader {
            bytes: &bytes,
            pos: 0,
            fields: vec![],
            tokens: vec![],
            strings: vec![],
            objects: vec![],
            traits: vec![],
        };
        r.expect(&[0, 0xbf], "这不是 Flash SOL 存档")?;
        let declared = r.u32()? as usize;
        r.expect(b"TCSO\0\x04\0\0\0\0", "找不到 SOL 的 TCSO 文件签名")?;
        let name = r.short_text()?.to_string();
        r.expect(&[0, 0, 0], "SOL 编码标记不正确")?;
        let version = r.byte()?;
        if !matches!(version, 0 | 3) {
            return Err(format!("不支持 AMF{version} 编码"));
        }
        let mut roots = Vec::new();
        while r.pos < bytes.len() {
            if version == 0 && r.is_amf0_trailer() {
                break;
            }
            let entry = r.pos;
            let key = if version == 0 {
                r.short_text()?
            } else {
                r.string3(None)?.1
            };
            let id = r.member(key, None, version, 0, entry, Slot::Root)?;
            r.expect(&[0], "SOL 字段之间缺少分隔字节")?;
            r.fields[id].entry.end = r.pos;
            roots.push(id);
        }
        let size_mismatch = declared != bytes.len() - 6;
        let Reader {
            fields,
            tokens,
            pos: root_end,
            ..
        } = r;
        Ok(Self {
            name,
            version,
            size_mismatch,
            bytes,
            fields,
            roots,
            root_end,
            tokens,
        })
    }

    pub fn path(&self, id: usize) -> String {
        let field = &self.fields[id];
        let mut path = field
            .parent
            .map(|parent| self.path(parent))
            .unwrap_or_default();
        path.push_str(&path_segment(field, path.is_empty()));
        path
    }

    pub fn available_types(&self, id: usize) -> Vec<Kind> {
        let field = &self.fields[id];
        if field.raw_vector || field.slot == Slot::Vector {
            return field
                .edit
                .as_ref()
                .map(|_| vec![field.kind])
                .unwrap_or_default();
        }
        if !TYPES.contains(&field.kind) {
            return Vec::new();
        }
        kinds_for(field.version())
    }

    pub fn text(&self, id: usize, limit: usize) -> String {
        let field = &self.fields[id];
        match &field.value {
            Value::None => field
                .children
                .as_ref()
                .map(|children| format!("{} 项", children.len()))
                .unwrap_or_default(),
            Value::Boolean(flag) => flag.to_string(),
            Value::Number(number) => match *number {
                f64::INFINITY => "Infinity".into(),
                f64::NEG_INFINITY => "-Infinity".into(),
                _ => number.to_string(),
            },
            Value::Integer(number) => number.to_string(),
            Value::Text(text) => clip(text, limit),
            Value::Bytes(span) if span.len() > limit => format!("{} 字节", span.len()),
            Value::Bytes(span) => self.bytes[span.clone()]
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect::<Vec<_>>()
                .join(" "),
            Value::Reference { index, .. } => format!("引用 #{index}"),
        }
    }

    pub fn change(&self, id: usize, kind: Kind, text: &str) -> Result<Option<Self>> {
        let field = &self.fields[id];
        if !self.available_types(id).contains(&kind) {
            return Err("此字段无法转换为选中的类型".into());
        }
        if kind == field.kind {
            let Some(edit) = &field.edit else {
                return Ok(None);
            };
            let input = parse_input(kind, text, edit.format)?;
            if same_value(&input, &field.value, &self.bytes) {
                return Ok(None);
            }
            if edit.format == Scalar::Str3 {
                let mut strings = Strings::new();
                let mut patches = Vec::new();
                for token in &self.tokens {
                    if let Token::String { span, text, field } = token {
                        let value = if *field == Some(id) {
                            input.text()
                        } else {
                            text
                        };
                        patches.push(Patch::new(span.clone(), strings.write(value)));
                    }
                }
                return self.apply(patches).map(Some);
            }
            return self
                .apply(vec![Patch::new(
                    edit.span.clone(),
                    scalar_bytes(edit.format, &input),
                )])
                .map(Some);
        }
        let input = parse_input(kind, text, Scalar::I29)?;
        self.legacy_guard(&field.span, field.version() == 0 && kind.complex())?;
        self.rewrite(field.span.clone(), vec![], |encoder| {
            let mut out = if field.embedded { vec![17] } else { vec![] };
            encoder.value(
                field.version(),
                &NewField {
                    name: String::new(),
                    kind,
                    input,
                    children: vec![],
                },
                &mut out,
            )?;
            Ok(out)
        })
        .map(Some)
    }

    pub fn delete(&self, id: usize) -> Result<Self> {
        let field = &self.fields[id];
        if !field.can_delete() {
            return Err("此字段的结构由类或容器定义，无法删除".into());
        }
        self.legacy_guard(&field.entry, false)?;
        let counts = if field.is_dense() {
            let (span, count) = self.fields[field.parent.unwrap()].dense.as_ref().unwrap();
            vec![count_patch(span, *count - 1, field.version)]
        } else {
            vec![]
        };
        self.rewrite(field.entry.clone(), counts, |_| Ok(vec![]))
    }

    fn member_by_name(&self, parent: Option<usize>, part: &Part) -> Result<Option<usize>> {
        let fields = if let Some(parent) = parent {
            self.fields[parent].children.as_deref().unwrap_or_default()
        } else {
            &self.roots
        };
        let dense = parent.is_some_and(|id| self.fields[id].dense.is_some());
        let mut matches = fields.iter().copied().filter(|&id| {
            let field = &self.fields[id];
            field.name.as_ref() == part.name && (!dense || field.is_dense() == part.index)
        });
        let found = matches.next();
        if matches.next().is_some() {
            return Err("路径匹配多个同名字段，请在目录中选择".into());
        }
        Ok(found)
    }

    pub fn find(&self, path: &str) -> Option<usize> {
        let mut parent = None;
        for part in parse_path(path).ok()? {
            parent = Some(self.member_by_name(parent, &part).ok()??);
        }
        parent
    }

    fn insertion(&self, parts: &[Part]) -> Result<(Option<usize>, usize, u8)> {
        let mut parent = None;
        for (index, part) in parts.iter().enumerate() {
            match self.member_by_name(parent, part)? {
                Some(_) if index == parts.len() - 1 => return Err("这个路径已经有变量".into()),
                Some(id) if self.fields[id].children.is_some() => parent = Some(id),
                Some(_) => return Err("路径经过一个无法容纳子字段的变量".into()),
                None => {
                    return Ok((
                        parent,
                        index,
                        parent
                            .map(|id| self.fields[id].version())
                            .unwrap_or(self.version),
                    ))
                }
            }
        }
        Err("请输入字段路径".into())
    }

    pub fn add_types(&self, folder: Option<usize>, path: &str) -> Vec<Kind> {
        let version = parse_path(path)
            .and_then(|parts| {
                self.insertion_in(folder, &parts)
                    .map(|(_, _, version)| version)
            })
            .unwrap_or_else(|_| {
                folder
                    .map(|id| self.fields[id].version())
                    .unwrap_or(self.version)
            });
        kinds_for(version)
    }

    fn insertion_in(
        &self,
        folder: Option<usize>,
        parts: &[Part],
    ) -> Result<(Option<usize>, usize, u8)> {
        let Some(mut parent) = folder else {
            return self.insertion(parts);
        };
        for (index, part) in parts.iter().enumerate() {
            match self.member_by_name(Some(parent), part)? {
                Some(_) if index == parts.len() - 1 => return Err("这个路径已经有变量".into()),
                Some(id) if self.fields[id].children.is_some() => parent = id,
                Some(_) => return Err("路径经过一个无法容纳子字段的变量".into()),
                None => return Ok((Some(parent), index, self.fields[parent].version())),
            }
        }
        Err("请输入字段路径".into())
    }

    pub fn add(&self, folder: Option<usize>, path: &str, kind: Kind, text: &str) -> Result<Self> {
        let parts = parse_path(path)?;
        let (parent_id, index, version) = self.insertion_in(folder, &parts)?;
        let parent = parent_id.map(|id| &self.fields[id]);
        let dense = parent
            .and_then(|field| field.dense.as_ref())
            .filter(|_| parts[index].index);
        let input = parse_input(kind, text, Scalar::I29)?;
        if !kinds_for(version).contains(&kind) {
            return Err(format!("AMF{version} 不支持这种类型"));
        }
        let new = NewField::from_parts(&parts[index..], kind, input)?;
        let (at, counts) = if let Some((span, count)) = dense {
            if parts[index].name != count.to_string() {
                return Err(format!("下一项的数组索引是 {count}"));
            }
            (
                parent.unwrap().span.end,
                vec![count_patch(span, *count + 1, version)],
            )
        } else {
            if new.name.is_empty() {
                return Err("字段名不能为空".into());
            }
            let at = match parent {
                Some(field) => field
                    .named_end
                    .ok_or("这个目录不能添加命名字段；密集数组请用下一个数字索引")?,
                None => self.root_end,
            };
            (at, vec![])
        };
        self.legacy_guard(&(at..at), version == 0 && new.kind.complex())?;
        self.rewrite(at..at, counts, |encoder| {
            let mut out = vec![];
            if dense.is_none() {
                encoder.name(version, &new.name, &mut out)?;
            }
            encoder.value(version, &new, &mut out)?;
            if parent.is_none() {
                out.push(0);
            }
            Ok(out)
        })
    }

    fn legacy_guard(&self, span: &Range<usize>, adds_complex: bool) -> Result<()> {
        if self.version != 0 {
            return Ok(());
        }
        let is_legacy = |field: &&Field| field.version == 0 && !field.embedded;
        let active_reference = self
            .fields
            .iter()
            .filter(is_legacy)
            .any(|field| field.kind == Kind::Reference && !span.contains(&field.span.start));
        let removes_complex = self
            .fields
            .iter()
            .filter(is_legacy)
            .any(|field| span.contains(&field.span.start) && field.kind.complex());
        if active_reference && (adds_complex || removes_complex) {
            Err("此 AMF0 存档含对象引用，不能安全地改变其对象结构".into())
        } else {
            Ok(())
        }
    }

    fn apply(&self, mut patches: Vec<Patch>) -> Result<Self> {
        let length = patches.iter().fold(self.bytes.len() as isize, |n, p| {
            n + p.bytes.len() as isize - p.span.len() as isize
        });
        if length > MAX_BYTES as isize {
            return Err("编辑后的存档超过 32 MB 上限".into());
        }
        patches.sort_by_key(|p| (p.span.start, p.span.end));
        let mut output = Vec::with_capacity(length.max(0) as usize);
        let mut offset = 0;
        for patch in patches {
            if offset > patch.span.start || patch.span.end > self.bytes.len() {
                return Err("编辑范围无效".into());
            }
            output.extend_from_slice(&self.bytes[offset..patch.span.start]);
            output.extend(patch.bytes);
            offset = patch.span.end;
        }
        output.extend_from_slice(&self.bytes[offset..]);
        let size = (output.len() - 6) as u32;
        output[2..6].copy_from_slice(&size.to_be_bytes());
        Self::parse(output)
    }

    fn rewrite(
        &self,
        span: Range<usize>,
        mut patches: Vec<Patch>,
        write: impl FnOnce(&mut Encoder) -> Result<Vec<u8>>,
    ) -> Result<Self> {
        let mut encoder = Encoder::default();
        let mut order = self
            .tokens
            .iter()
            .filter(|token| !span.contains(&token.at()))
            .collect::<Vec<_>>();
        order.sort_by_key(|token| token.at());
        let mut change = Some(write);
        for token in order {
            if token.at() >= span.start {
                if let Some(write) = change.take() {
                    patches.push(Patch::new(span.clone(), write(&mut encoder)?));
                }
            }
            match token {
                Token::String { span, text, .. } => {
                    patches.push(Patch::new(span.clone(), encoder.strings.write(text)))
                }
                Token::Object { target, .. } => {
                    encoder.objects.insert(*target, encoder.object_count);
                    encoder.object_count += 1;
                }
                Token::Trait { target, .. } => {
                    encoder.traits.insert(*target, encoder.trait_count);
                    encoder.trait_count += 1;
                }
                Token::ObjectRef { span, target } => {
                    let index = encoder
                        .objects
                        .get(target)
                        .ok_or("其他字段仍引用此对象，无法删除或替换")?;
                    patches.push(Patch::new(span.clone(), u29(index * 2)));
                }
                Token::TraitRef { span, target } => {
                    let index = encoder
                        .traits
                        .get(target)
                        .ok_or("其他字段仍引用此类定义，无法删除或替换")?;
                    patches.push(Patch::new(span.clone(), u29(index * 4 + 1)));
                }
            }
        }
        if let Some(write) = change {
            patches.push(Patch::new(span, write(&mut encoder)?));
        }
        self.apply(patches)
    }
}

pub fn clip(text: &str, limit: usize) -> String {
    match text.char_indices().nth(limit) {
        Some((end, _)) => format!("{}…", &text[..end]),
        None => text.into(),
    }
}

fn kinds_for(version: u8) -> Vec<Kind> {
    TYPES
        .iter()
        .copied()
        .filter(|kind| version == 3 || !matches!(kind, Kind::Integer | Kind::Bytes))
        .collect()
}

fn path_segment(field: &Field, first: bool) -> String {
    if field.is_dense() {
        return format!("[{}]", field.name);
    }
    let name = field.name.as_ref();
    if name.is_empty()
        || name == "$"
        || name.bytes().all(|b| b.is_ascii_digit())
        || name
            .chars()
            .any(|c| c.is_whitespace() || ".[]\"\\".contains(c))
    {
        return format!("[{}]", serde_json::to_string(name).unwrap());
    }
    if first {
        name.into()
    } else {
        format!(".{name}")
    }
}

struct Part {
    name: String,
    index: bool,
}

fn parse_path(path: &str) -> Result<Vec<Part>> {
    let invalid = "路径格式不正确，例如 progress.gold、items[0] 或 [\"带点.的名称\"]";
    let mut rest = path.trim();
    if let Some(after) = rest.strip_prefix("$.") {
        rest = after;
    } else if rest.starts_with("$[") || rest == "$" {
        rest = &rest[1..];
    }
    let mut parts = Vec::new();
    while !rest.is_empty() {
        let (name, quoted) = if let Some(bracket) = rest.strip_prefix('[') {
            if bracket.starts_with('"') {
                let mut escaped = false;
                let end = bracket
                    .char_indices()
                    .skip(1)
                    .find_map(|(i, c)| {
                        if escaped {
                            escaped = false;
                            None
                        } else if c == '\\' {
                            escaped = true;
                            None
                        } else if c == '"' {
                            Some(i + 1)
                        } else {
                            None
                        }
                    })
                    .ok_or(invalid)?;
                let decoded = serde_json::from_str::<String>(&bracket[..end])
                    .map_err(|_| "路径中的引号或转义无效")?;
                rest = bracket[end..].strip_prefix(']').ok_or(invalid)?;
                (decoded, true)
            } else {
                let end = bracket.find(']').ok_or(invalid)?;
                let name = &bracket[..end];
                if name.is_empty() || !name.bytes().all(|b| b.is_ascii_digit()) {
                    return Err(invalid.into());
                }
                rest = &bracket[end + 1..];
                (name.into(), false)
            }
        } else {
            let split = rest
                .find(|c: char| c.is_whitespace() || ".[]\"\\".contains(c))
                .unwrap_or(rest.len());
            if split == 0 {
                return Err(invalid.into());
            }
            let name = rest[..split].to_string();
            rest = &rest[split..];
            (name, false)
        };
        let index = !quoted
            && (name == "0"
                || (!name.starts_with('0') && name.bytes().all(|b| b.is_ascii_digit())));
        parts.push(Part { name, index });
        if let Some(after) = rest.strip_prefix('.') {
            if after.is_empty() || after.starts_with('[') {
                return Err("字段路径中有空段".into());
            }
            rest = after;
        } else if !rest.is_empty() && !rest.starts_with('[') {
            return Err(invalid.into());
        }
    }
    if parts.is_empty() || parts.len() > MAX_DEPTH {
        return Err("请输入有效的字段路径".into());
    }
    Ok(parts)
}

enum Input {
    None,
    Number(f64),
    Integer(i64),
    Bool(bool),
    Text(String),
    Bytes(Vec<u8>),
}

impl Input {
    fn text(&self) -> &str {
        if let Self::Text(text) = self {
            text
        } else {
            unreachable!()
        }
    }
    fn number(&self) -> f64 {
        if let Self::Number(value) = *self {
            value
        } else {
            unreachable!()
        }
    }
    fn int(&self) -> i64 {
        if let Self::Integer(value) = *self {
            value
        } else {
            unreachable!()
        }
    }
    fn flag(&self) -> bool {
        if let Self::Bool(value) = *self {
            value
        } else {
            unreachable!()
        }
    }
}

fn parse_input(kind: Kind, text: &str, scalar: Scalar) -> Result<Input> {
    let numeric = text.trim();
    let number = || {
        let value = numeric.parse::<f64>().map_err(|_| "请输入有效的数字")?;
        if value.is_finite() || matches!(numeric, "NaN" | "Infinity" | "-Infinity" | "+Infinity") {
            Ok(value)
        } else {
            Err("请输入有效的数字")
        }
    };
    Ok(match kind {
        Kind::Number => Input::Number(number()?),
        Kind::Date => {
            let value = number()?;
            if !value.is_finite() {
                return Err("请输入有效的毫秒时间戳".into());
            }
            Input::Number(value)
        }
        Kind::Integer => {
            let value = number()?;
            let (min, max) = match scalar {
                Scalar::I32 => (i64::from(i32::MIN), i64::from(i32::MAX)),
                Scalar::U32 => (0, i64::from(u32::MAX)),
                _ => (-268_435_456, 268_435_455),
            };
            if !value.is_finite() || value.fract() != 0. || value < min as f64 || value > max as f64
            {
                return Err(format!("请输入 {min} 到 {max} 之间的整数"));
            }
            Input::Integer(value as i64)
        }
        Kind::Boolean => match numeric {
            "true" => Input::Bool(true),
            "false" => Input::Bool(false),
            _ => return Err("布尔值只能是 true 或 false".into()),
        },
        Kind::String | Kind::Xml => Input::Text(text.into()),
        Kind::Bytes => {
            let hex = text
                .chars()
                .filter(|c| !c.is_whitespace())
                .collect::<String>();
            if !hex.bytes().all(|b| b.is_ascii_hexdigit()) || hex.len() % 2 != 0 {
                return Err("请输入成对的十六进制字符，例如 0A FF".into());
            }
            Input::Bytes(
                hex.as_bytes()
                    .chunks_exact(2)
                    .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
                    .collect(),
            )
        }
        _ => Input::None,
    })
}

fn same_value(input: &Input, original: &Value, bytes: &[u8]) -> bool {
    match (input, original) {
        (Input::Number(a), Value::Number(b)) => {
            a.to_bits() == b.to_bits() || (a.is_nan() && b.is_nan())
        }
        (Input::Integer(a), Value::Integer(b)) => a == b,
        (Input::Bool(a), Value::Boolean(b)) => a == b,
        (Input::Text(a), Value::Text(b)) => a == b.as_ref(),
        (Input::Bytes(a), Value::Bytes(b)) => a.as_slice() == &bytes[b.clone()],
        (Input::None, Value::None) => true,
        _ => false,
    }
}

struct Patch {
    span: Range<usize>,
    bytes: Vec<u8>,
}

impl Patch {
    fn new(span: Range<usize>, bytes: Vec<u8>) -> Self {
        Self { span, bytes }
    }
}

fn u29(value: usize) -> Vec<u8> {
    let b = |shift: usize| ((value >> shift) & 127) as u8;
    match value {
        0..=0x7f => vec![b(0)],
        0x80..=0x3fff => vec![b(7) | 128, b(0)],
        0x4000..=0x1fffff => vec![b(14) | 128, b(7) | 128, b(0)],
        _ => vec![b(22) | 128, b(15) | 128, b(8) | 128, value as u8],
    }
}

fn count_patch(span: &Range<usize>, count: usize, version: u8) -> Patch {
    Patch::new(
        span.clone(),
        if version == 3 {
            u29(count * 2 + 1)
        } else {
            (count as u32).to_be_bytes().to_vec()
        },
    )
}

fn blob3(bytes: &[u8]) -> Vec<u8> {
    let mut out = u29(bytes.len() * 2 + 1);
    out.extend_from_slice(bytes);
    out
}

fn scalar_bytes(format: Scalar, input: &Input) -> Vec<u8> {
    match format {
        Scalar::Float => input.number().to_be_bytes().to_vec(),
        Scalar::I29 => u29((input.int() & 0x1fff_ffff) as usize),
        Scalar::I32 => (input.int() as i32).to_be_bytes().to_vec(),
        Scalar::U32 => (input.int() as u32).to_be_bytes().to_vec(),
        Scalar::Bool0 => vec![u8::from(input.flag())],
        Scalar::Bool3 => vec![2 + u8::from(input.flag())],
        Scalar::Text3 => blob3(input.text().as_bytes()),
        Scalar::Bytes3 => {
            if let Input::Bytes(bytes) = input {
                blob3(bytes)
            } else {
                unreachable!()
            }
        }
        Scalar::Text32 | Scalar::Str0 => {
            let text = input.text().as_bytes();
            let mut out = vec![];
            if format == Scalar::Str0 && text.len() <= 0xffff {
                out.push(2);
                out.extend((text.len() as u16).to_be_bytes());
            } else {
                if format == Scalar::Str0 {
                    out.push(12);
                }
                out.extend((text.len() as u32).to_be_bytes());
            }
            out.extend_from_slice(text);
            out
        }
        Scalar::Str3 => unreachable!(),
    }
}

struct NewField {
    name: String,
    kind: Kind,
    input: Input,
    children: Vec<NewField>,
}

impl NewField {
    fn from_parts(parts: &[Part], kind: Kind, input: Input) -> Result<Self> {
        let name = parts[0].name.clone();
        let Some(next) = parts.get(1) else {
            return Ok(Self {
                name,
                kind,
                input,
                children: vec![],
            });
        };
        if next.index && next.name != "0" {
            return Err("新数组从索引 0 开始".into());
        }
        if next.name.is_empty() {
            return Err("新增嵌套对象的字段名不能为空".into());
        }
        let children = vec![Self::from_parts(&parts[1..], kind, input)?];
        Ok(Self {
            name,
            kind: if next.index {
                Kind::Array
            } else {
                Kind::Object
            },
            input: Input::None,
            children,
        })
    }
}

type Strings = HashMap<Arc<str>, usize>;
trait StringTable {
    fn write(&mut self, text: &str) -> Vec<u8>;
}
impl StringTable for Strings {
    fn write(&mut self, text: &str) -> Vec<u8> {
        if text.is_empty() {
            return vec![1];
        }
        if let Some(index) = self.get(text) {
            return u29(index * 2);
        }
        self.insert(Arc::from(text), self.len());
        blob3(text.as_bytes())
    }
}

#[derive(Default)]
struct Encoder {
    strings: Strings,
    objects: HashMap<usize, usize>,
    traits: HashMap<usize, usize>,
    object_count: usize,
    trait_count: usize,
}

impl Encoder {
    fn name(&mut self, version: u8, name: &str, out: &mut Vec<u8>) -> Result<()> {
        if version == 3 {
            out.extend(self.strings.write(name));
        } else {
            let length =
                u16::try_from(name.len()).map_err(|_| "字段名的 UTF-8 编码超过 65,535 字节")?;
            out.extend(length.to_be_bytes());
            out.extend_from_slice(name.as_bytes());
        }
        Ok(())
    }

    fn value(&mut self, version: u8, field: &NewField, out: &mut Vec<u8>) -> Result<()> {
        let input = &field.input;
        if version == 0 {
            match field.kind {
                Kind::Number => {
                    out.push(0);
                    out.extend(scalar_bytes(Scalar::Float, input));
                }
                Kind::Boolean => out.extend([1, u8::from(input.flag())]),
                Kind::String => out.extend(scalar_bytes(Scalar::Str0, input)),
                Kind::Null => out.push(5),
                Kind::Undefined => out.push(6),
                Kind::Date => {
                    out.push(11);
                    out.extend(scalar_bytes(Scalar::Float, input));
                    out.extend([0, 0]);
                }
                Kind::Xml => {
                    out.push(15);
                    out.extend(scalar_bytes(Scalar::Text32, input));
                }
                Kind::Object => {
                    out.push(3);
                    for child in &field.children {
                        self.name(version, &child.name, out)?;
                        self.value(version, child, out)?;
                    }
                    out.extend([0, 0, 9]);
                }
                Kind::Array => {
                    out.push(10);
                    out.extend((field.children.len() as u32).to_be_bytes());
                    for child in &field.children {
                        self.value(version, child, out)?;
                    }
                }
                _ => return Err("AMF0 不支持这种字段类型".into()),
            }
            return Ok(());
        }
        match field.kind {
            Kind::Undefined => out.push(0),
            Kind::Null => out.push(1),
            Kind::Boolean => out.extend(scalar_bytes(Scalar::Bool3, input)),
            Kind::Integer => {
                out.push(4);
                out.extend(scalar_bytes(Scalar::I29, input));
            }
            Kind::Number => {
                out.push(5);
                out.extend(scalar_bytes(Scalar::Float, input));
            }
            Kind::String => {
                out.push(6);
                out.extend(self.strings.write(input.text()));
            }
            Kind::Date | Kind::Xml | Kind::Bytes => {
                self.object_count += 1;
                let (marker, format) = match field.kind {
                    Kind::Date => (8, Scalar::Float),
                    Kind::Xml => (11, Scalar::Text3),
                    _ => (12, Scalar::Bytes3),
                };
                out.push(marker);
                if field.kind == Kind::Date {
                    out.push(1);
                }
                out.extend(scalar_bytes(format, input));
            }
            Kind::Array => {
                self.object_count += 1;
                out.push(9);
                out.extend(u29(field.children.len() * 2 + 1));
                out.push(1);
                for child in &field.children {
                    self.value(version, child, out)?;
                }
            }
            Kind::Object => {
                self.object_count += 1;
                self.trait_count += 1;
                out.extend([10, 11, 1]);
                for child in &field.children {
                    self.name(version, &child.name, out)?;
                    self.value(version, child, out)?;
                }
                out.push(1);
            }
            _ => return Err("无法写入此字段类型".into()),
        }
        Ok(())
    }
}
