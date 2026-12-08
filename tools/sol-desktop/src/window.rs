use crate::disk::{self, Scan};
use crate::sol::{self, Kind, Sol, Value};
use native_windows_gui as nwg;
use std::cell::RefCell;
use std::cmp::Ordering;
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::mpsc;

const SCAN_PAGE: usize = 30;
const PAGE_SIZES: &[usize] = &[10, 25, 50, 100, 200];
const VALUE_LIMIT: usize = 65_536;

#[derive(Default)]
struct Ui {
    window: nwg::Window,
    heading: nwg::Label,
    file: nwg::Label,
    status: nwg::Label,
    open: nwg::Button,
    export: nwg::Button,
    undo: nwg::Button,
    scan_heading: nwg::Label,
    scan_hint: nwg::Label,
    scan_default: nwg::Button,
    scan_folder: nwg::Button,
    scan_filter: nwg::TextInput,
    scan_path: nwg::TextInput,
    scan_list: nwg::ListView,
    scan_open: nwg::Button,
    reveal: nwg::Button,
    scan_previous: nwg::Button,
    scan_next: nwg::Button,
    scan_range: nwg::Label,
    var_heading: nwg::Label,
    list: nwg::Button,
    directory: nwg::Button,
    add: nwg::Button,
    filter: nwg::TextInput,
    path: nwg::Label,
    root: nwg::Button,
    up: nwg::Button,
    fields: nwg::ListView,
    previous: nwg::Button,
    next: nwg::Button,
    page: nwg::TextInput,
    go: nwg::Button,
    range: nwg::Label,
    per_page: nwg::ComboBox<String>,
    edit_heading: nwg::Label,
    edit_path: nwg::TextInput,
    format: nwg::ComboBox<String>,
    value: nwg::TextBox,
    apply: nwg::Button,
    delete: nwg::Button,
    enter: nwg::Button,
    cancel: nwg::Button,
    notice: nwg::Notice,
    title_font: nwg::Font,
}

trait Place {
    fn place(&self, x: i32, y: i32, width: i32, height: i32);
}
macro_rules! placeable {
    ($($kind:ty),+) => {$(impl Place for $kind {
        fn place(&self, x: i32, y: i32, width: i32, height: i32) {
            self.set_position(x, y);
            self.set_size(width.max(1) as u32, height.max(1) as u32);
        }
    })+};
}
placeable!(
    nwg::Label,
    nwg::Button,
    nwg::TextInput,
    nwg::TextBox,
    nwg::ListView,
    nwg::ComboBox<String>
);

fn row(x: i32, y: i32, height: i32, controls: &[(&dyn Place, i32)]) {
    let mut left = x;
    for (control, width) in controls {
        control.place(left, y, *width, height);
        left += width + 6;
    }
}

impl Ui {
    fn new(visible: bool) -> Result<Self, nwg::NwgError> {
        let mut ui = Self::default();
        let mut flags = nwg::WindowFlags::MAIN_WINDOW;
        if visible {
            flags |= nwg::WindowFlags::VISIBLE;
        }
        nwg::Window::builder()
            .title("Flash 存档编辑器 · WestCreeper")
            .size((1216, 800))
            .center(true)
            .accept_files(true)
            .flags(flags)
            .build(&mut ui.window)?;
        nwg::Font::builder()
            .family("Microsoft YaHei UI")
            .size(22)
            .weight(650)
            .build(&mut ui.title_font)?;
        macro_rules! label {
            ($id:ident, $title:expr) => {
                nwg::Label::builder()
                    .parent(&ui.window)
                    .text($title)
                    .build(&mut ui.$id)?
            };
        }
        macro_rules! button {
            ($id:ident, $title:expr) => {
                nwg::Button::builder()
                    .parent(&ui.window)
                    .text($title)
                    .build(&mut ui.$id)?
            };
        }
        macro_rules! input {
            ($id:ident, $title:expr) => {
                nwg::TextInput::builder()
                    .parent(&ui.window)
                    .placeholder_text(Some($title))
                    .build(&mut ui.$id)?
            };
        }
        nwg::Label::builder()
            .parent(&ui.window)
            .text("Flash 存档编辑器")
            .font(Some(&ui.title_font))
            .build(&mut ui.heading)?;
        label!(
            file,
            "打开 .sol 文件，或从左侧扫描结果选择存档。也可直接拖入单个文件。"
        );
        label!(status, "单个存档上限 32 MB · AMF0 / AMF3");
        button!(open, "打开存档…");
        button!(export, "另存为 .sol…");
        button!(undo, "撤销上一步");
        label!(scan_heading, "存档扫描");
        label!(scan_hint, "Flash Player、Ruffle 和旧版浏览器");
        button!(scan_default, "扫描常见目录");
        button!(scan_folder, "自选文件夹…");
        input!(scan_filter, "筛选文件名或所在目录");
        input!(scan_path, "选中文件的完整目录");
        ui.scan_path.set_readonly(true);
        button!(scan_open, "编辑选中文件");
        button!(reveal, "打开所在文件夹");
        button!(scan_previous, "上一页");
        button!(scan_next, "下一页");
        label!(scan_range, "尚未扫描");
        label!(var_heading, "存档变量");
        button!(list, "列表模式");
        button!(directory, "目录模式");
        button!(add, "＋ 新增变量");
        input!(filter, "搜索名称或路径");
        label!(path, "根目录");
        button!(root, "根目录");
        button!(up, "上一级");
        button!(previous, "上一页");
        button!(next, "下一页");
        input!(page, "页码");
        button!(go, "跳转");
        label!(range, "");
        label!(edit_heading, "变量详情");
        input!(edit_path, "字段路径");
        button!(apply, "应用修改");
        button!(delete, "删除变量");
        button!(enter, "进入目录");
        button!(cancel, "取消新增");
        nwg::TextBox::builder()
            .parent(&ui.window)
            .readonly(true)
            .build(&mut ui.value)?;
        ui.value.set_limit(VALUE_LIMIT * 3);
        nwg::ComboBox::builder()
            .parent(&ui.window)
            .collection(Vec::<String>::new())
            .build(&mut ui.format)?;
        nwg::ComboBox::builder()
            .parent(&ui.window)
            .collection(PAGE_SIZES.iter().map(|n| format!("{n} 项 / 页")).collect())
            .selected_index(Some(1))
            .build(&mut ui.per_page)?;
        for view in [&mut ui.scan_list, &mut ui.fields] {
            nwg::ListView::builder()
                .parent(&ui.window)
                .list_style(nwg::ListViewStyle::Detailed)
                .flags(
                    nwg::ListViewFlags::VISIBLE
                        | nwg::ListViewFlags::TAB_STOP
                        | nwg::ListViewFlags::SINGLE_SELECTION
                        | nwg::ListViewFlags::ALWAYS_SHOW_SELECTION,
                )
                .ex_flags(nwg::ListViewExFlags::FULL_ROW_SELECT)
                .build(view)?;
        }
        for name in ["文件名", "所在目录"] {
            ui.scan_list.insert_column(name);
        }
        for name in ["字段路径", "类型", "当前值"] {
            ui.fields.insert_column(name);
        }
        nwg::Notice::builder()
            .parent(&ui.window)
            .build(&mut ui.notice)?;
        Ok(ui)
    }

    fn layout(&self) {
        let (width, height) = self.window.size();
        let w = width.max(810) as i32;
        let h = height.max(630) as i32;
        let scan_width = (w * 29 / 100).clamp(260, 375);
        let x = scan_width + 35;
        let right = w - x - 17;
        let fields_bottom = (h * 59 / 100).max(360);
        self.heading.place(16, 13, 290, 37);
        row(
            w - 360,
            15,
            33,
            &[(&self.open, 107), (&self.export, 115), (&self.undo, 106)],
        );
        self.file.place(17, 55, w - 44, 23);
        self.status.place(17, h - 28, w - 40, 22);
        self.scan_heading.place(17, 90, scan_width, 23);
        self.scan_hint.place(17, 116, scan_width, 21);
        let half = (scan_width - 6) / 2;
        row(
            17,
            144,
            30,
            &[(&self.scan_default, half), (&self.scan_folder, half)],
        );
        self.scan_filter.place(17, 182, scan_width, 28);
        self.scan_list.place(17, 218, scan_width, h - 375);
        self.scan_list
            .set_column_width(0, (scan_width * 40 / 100) as isize);
        self.scan_list
            .set_column_width(1, (scan_width * 60 / 100 - 20) as isize);
        self.scan_path.place(17, h - 150, scan_width, 27);
        row(
            17,
            h - 117,
            28,
            &[(&self.scan_open, half), (&self.reveal, half)],
        );
        row(
            17,
            h - 79,
            28,
            &[
                (&self.scan_previous, 62),
                (&self.scan_range, scan_width - 136),
                (&self.scan_next, 62),
            ],
        );
        self.var_heading.place(x, 90, 88, 26);
        row(
            x + 90,
            85,
            31,
            &[(&self.list, 78), (&self.directory, 78), (&self.add, 94)],
        );
        self.filter.place(x, 124, right, 28);
        row(
            x,
            157,
            27,
            &[(&self.root, 62), (&self.up, 62), (&self.path, right - 136)],
        );
        self.fields.place(x, 190, right, fields_bottom - 190);
        let name_width = right * 49 / 100;
        self.fields.set_column_width(0, name_width as isize);
        self.fields.set_column_width(1, 95);
        self.fields
            .set_column_width(2, (right - name_width - 113) as isize);
        row(
            x,
            fields_bottom + 8,
            27,
            &[
                (&self.previous, 62),
                (&self.page, 46),
                (&self.go, 48),
                (&self.next, 62),
                (&self.per_page, 90),
                (&self.range, right - 338),
            ],
        );
        self.edit_heading.place(x, fields_bottom + 45, right, 22);
        row(
            x,
            fields_bottom + 71,
            27,
            &[(&self.edit_path, right - 137), (&self.format, 131)],
        );
        self.value
            .place(x, fields_bottom + 105, right, h - fields_bottom - 178);
        row(
            x,
            h - 64,
            27,
            &[
                (&self.apply, 91),
                (&self.delete, 89),
                (&self.enter, 89),
                (&self.cancel, 87),
            ],
        );
    }

    fn confirm(&self, title: &str, content: &str) -> bool {
        nwg::modal_message(
            &self.window,
            &nwg::MessageParams {
                title,
                content,
                buttons: nwg::MessageButtons::YesNo,
                icons: nwg::MessageIcons::Question,
            },
        ) == nwg::MessageChoice::Yes
    }

    fn pick(
        &self,
        action: nwg::FileDialogAction,
        title: &str,
    ) -> Result<Option<PathBuf>, nwg::NwgError> {
        let mut dialog = nwg::FileDialog::default();
        let mut builder = nwg::FileDialog::builder().title(title).action(action);
        if action != nwg::FileDialogAction::OpenDirectory {
            builder = builder.filters("Flash 存档 (*.sol)");
        }
        builder.build(&mut dialog)?;
        if dialog.run(Some(&self.window)) {
            dialog.get_selected_item().map(|item| Some(item.into()))
        } else {
            Ok(None)
        }
    }
}

#[derive(Default, Clone, Copy, PartialEq, Eq)]
enum Mode {
    #[default]
    List,
    Directory,
}

#[derive(Clone, Copy)]
struct Sort {
    column: usize,
    ascending: bool,
}

struct OpenSave {
    path: PathBuf,
    data: Sol,
    revision: usize,
    saved: usize,
}

#[derive(Default)]
struct State {
    current: Option<OpenSave>,
    undo: VecDeque<(Vec<u8>, usize)>,
    revision: usize,
    mode: Mode,
    folder: Option<usize>,
    selection: Option<usize>,
    adding: bool,
    edit_kinds: Vec<Kind>,
    sort: [Option<Sort>; 2],
    matched: Vec<usize>,
    rows: Vec<usize>,
    page: usize,
    scanned: Vec<PathBuf>,
    scan_rows: Vec<usize>,
    scan_page: usize,
    scan_busy: bool,
    scan_result: Option<mpsc::Receiver<Scan>>,
}

impl State {
    fn dirty(&self) -> bool {
        self.current
            .as_ref()
            .is_some_and(|save| save.revision != save.saved)
    }

    fn open(&mut self, ui: &Ui, path: PathBuf) {
        if self.dirty()
            && !ui.confirm(
                "放弃未保存修改？",
                "当前存档还有未导出的修改。要打开另一个存档吗？",
            )
        {
            return;
        }
        match disk::open(&path) {
            Ok(data) => {
                let status = if data.size_mismatch {
                    "原存档的文件头长度与实际大小不同"
                } else {
                    "存档已打开"
                };
                self.current = Some(OpenSave {
                    path,
                    data,
                    revision: 0,
                    saved: 0,
                });
                self.undo.clear();
                self.folder = None;
                self.selection = None;
                self.adding = false;
                self.page = 0;
                ui.filter.set_text("");
                self.refresh(ui, status);
            }
            Err(error) => ui.status.set_text(&error),
        }
    }

    fn export(&mut self, ui: &Ui) {
        let Some(save) = &mut self.current else {
            return;
        };
        match ui.pick(nwg::FileDialogAction::Save, "另存为 .sol 存档") {
            Ok(Some(mut path)) => {
                if !path
                    .extension()
                    .is_some_and(|e| e.eq_ignore_ascii_case("sol"))
                {
                    let mut name = path.into_os_string();
                    name.push(".sol");
                    path = PathBuf::from(name);
                    if path.exists() && !ui.confirm("替换文件？", &path.to_string_lossy()) {
                        return;
                    }
                }
                match disk::export(&path, &save.data.bytes) {
                    Ok(()) => {
                        save.saved = save.revision;
                        ui.status.set_text(&format!("已导出到 {}", path.display()));
                    }
                    Err(error) => ui.status.set_text(&format!("无法导出存档：{error}")),
                }
            }
            Ok(None) => {}
            Err(error) => ui.status.set_text(&error.to_string()),
        }
    }

    fn refresh(&mut self, ui: &Ui, message: &str) {
        if let Some(save) = &self.current {
            let name = save.path.file_name().unwrap_or_default().to_string_lossy();
            let lso = if save.data.name.is_empty()
                || save
                    .path
                    .file_stem()
                    .is_some_and(|stem| stem == save.data.name.as_str())
            {
                String::new()
            } else {
                format!(" · {}", save.data.name)
            };
            ui.file.set_text(&format!(
                "{name} · AMF{}{} · {} 个变量",
                save.data.version,
                lso,
                save.data.fields.len()
            ));
        }
        if !message.is_empty() {
            ui.status.set_text(message);
        }
        self.rebuild_fields(ui);
        self.inspector(ui);
    }

    fn mode_index(&self) -> usize {
        usize::from(self.mode == Mode::Directory)
    }

    fn rebuild_fields(&mut self, ui: &Ui) {
        self.matched.clear();
        if let Some(save) = &self.current {
            let data = &save.data;
            let query = ui.filter.text().trim().to_lowercase();
            self.matched = if self.mode == Mode::List {
                (0..data.fields.len()).collect()
            } else if let Some(folder) = self.folder {
                data.fields[folder].children.clone().unwrap_or_default()
            } else {
                data.roots.clone()
            };
            if !query.is_empty() {
                self.matched.retain(|&id| {
                    data.fields[id].name.to_lowercase().contains(&query)
                        || data.path(id).to_lowercase().contains(&query)
                });
            }
            if let Some(sort) = self.sort[self.mode_index()] {
                let directory = self.mode == Mode::Directory;
                self.matched.sort_by_cached_key(|&id| {
                    let key = match sort.column {
                        0 => SortKey::Text(
                            if directory {
                                data.fields[id].name.to_string()
                            } else {
                                data.path(id)
                            }
                            .to_lowercase(),
                        ),
                        1 => SortKey::Text(data.fields[id].kind.label().into()),
                        _ => SortKey::value(data, id),
                    };
                    SortOrder {
                        key,
                        ascending: sort.ascending,
                    }
                });
            }
        }
        self.field_page(ui);
    }

    fn field_page(&mut self, ui: &Ui) {
        let size = PAGE_SIZES[ui.per_page.selection().unwrap_or(1)];
        let count = self.matched.len();
        let pages = count.div_ceil(size).max(1);
        self.page = self.page.min(pages - 1);
        let start = self.page * size;
        self.rows = self.matched[start..(start + size).min(count)].to_vec();
        ui.fields.clear();
        let have_file = self.current.is_some();
        let directory = self.mode == Mode::Directory;
        if let Some(save) = &self.current {
            for (i, &id) in self.rows.iter().enumerate() {
                let field = &save.data.fields[id];
                let name = if directory {
                    field.name.to_string()
                } else {
                    save.data.path(id)
                };
                ui.fields.insert_items_row(
                    None,
                    &[
                        &sol::clip(&name, 240),
                        field.kind.label(),
                        &sol::clip(&save.data.text(id, 96).replace(['\r', '\n'], " "), 96),
                    ],
                );
                if self.selection == Some(id) {
                    ui.fields.select_item(i, true);
                }
            }
            let path = self
                .folder
                .map(|id| save.data.path(id))
                .unwrap_or_else(|| "根目录".into());
            ui.path.set_text(&sol::clip(&path, 170));
        }
        let sort = self.sort[self.mode_index()];
        for (column, name) in [
            if directory {
                "字段名"
            } else {
                "字段路径"
            },
            "类型",
            "当前值",
        ]
        .into_iter()
        .enumerate()
        {
            let caption = match sort.filter(|s| s.column == column) {
                Some(s) => format!("{name} {}", if s.ascending { "↑" } else { "↓" }),
                None => name.into(),
            };
            ui.fields.update_column(
                column,
                nwg::InsertListViewColumn {
                    text: Some(caption),
                    ..Default::default()
                },
            );
        }
        ui.page.set_text(&(self.page + 1).to_string());
        ui.range.set_text(&format!("/ {pages} 页 · {count} 项"));
        ui.previous.set_enabled(self.page > 0);
        ui.next.set_enabled(self.page + 1 < pages);
        ui.root.set_enabled(directory && self.folder.is_some());
        ui.up.set_enabled(directory && self.folder.is_some());
        ui.list.set_enabled(have_file && directory);
        ui.directory.set_enabled(have_file && !directory);
        ui.filter.set_enabled(have_file);
        ui.export.set_enabled(have_file);
        ui.undo.set_enabled(!self.undo.is_empty());
        ui.add.set_enabled(
            have_file
                && self
                    .folder
                    .is_none_or(|id| self.current.as_ref().unwrap().data.fields[id].can_add()),
        );
    }

    fn inspector(&mut self, ui: &Ui) {
        ui.cancel.set_visible(self.adding);
        ui.apply.set_text(if self.adding {
            "新增变量"
        } else {
            "应用修改"
        });
        ui.edit_path.set_readonly(!self.adding);
        ui.delete.set_enabled(false);
        ui.enter.set_enabled(false);
        ui.edit_heading.set_text("变量详情");
        let (types, selected_kind, value, can_write) = if let Some(save) = &self.current {
            if self.adding {
                ui.edit_heading
                    .set_text("新增变量 · 输入字段路径，例如 progress.gold 或 items[0]");
                (
                    save.data.add_types(self.folder, &ui.edit_path.text()),
                    Some(Kind::Number),
                    "0".into(),
                    true,
                )
            } else if let Some(id) = self.selection {
                let f = &save.data.fields[id];
                ui.edit_path.set_text(&sol::clip(&save.data.path(id), 260));
                if !f.detail.is_empty() {
                    ui.edit_heading
                        .set_text(&format!("变量详情 · {}", sol::clip(&f.detail, 64)));
                }
                ui.delete.set_enabled(f.can_delete());
                let reference = matches!(
                    f.value,
                    Value::Reference {
                        target: Some(_),
                        ..
                    }
                );
                ui.enter.set_text(if reference {
                    "引用目标"
                } else {
                    "进入目录"
                });
                ui.enter.set_enabled(reference || f.children.is_some());
                let can_write = !matches!(&f.value, Value::Bytes(span) if span.len() > VALUE_LIMIT)
                    && !matches!(&f.value, Value::Text(text) if text.chars().nth(VALUE_LIMIT).is_some());
                (
                    save.data.available_types(id),
                    Some(f.kind),
                    save.data.text(id, VALUE_LIMIT),
                    can_write,
                )
            } else {
                (vec![], None, String::new(), false)
            }
        } else {
            (vec![], None, String::new(), false)
        };
        if !self.adding && self.selection.is_none() {
            ui.edit_path.set_text("");
        }
        self.set_types(ui, types, selected_kind);
        ui.value.set_text_unix2dos(&value);
        let active_kind = ui
            .format
            .selection()
            .and_then(|i| self.edit_kinds.get(i))
            .copied();
        ui.value
            .set_readonly(!can_write || !active_kind.is_some_and(Kind::has_input));
        ui.apply.set_enabled(can_write && active_kind.is_some());
    }

    fn set_types(&mut self, ui: &Ui, types: Vec<Kind>, kind: Option<Kind>) {
        let selected = kind
            .and_then(|kind| types.iter().position(|&value| value == kind))
            .or_else(|| (!types.is_empty()).then_some(0));
        ui.format
            .set_collection(types.iter().map(|kind| kind.label().to_string()).collect());
        ui.format.set_selection(selected);
        ui.format.set_enabled(types.len() > 1);
        self.edit_kinds = types;
    }

    fn choose_type(&mut self, ui: &Ui) {
        let Some(kind) = ui
            .format
            .selection()
            .and_then(|index| self.edit_kinds.get(index))
            .copied()
        else {
            return;
        };
        let existing = self
            .current
            .as_ref()
            .and_then(|save| self.selection.map(|id| (&save.data, id)))
            .filter(|(data, id)| !self.adding && data.fields[*id].kind == kind);
        let text = existing
            .map(|(data, id)| data.text(id, VALUE_LIMIT))
            .unwrap_or_else(|| match kind {
                Kind::Number | Kind::Integer | Kind::Date => "0".into(),
                Kind::Boolean => "false".into(),
                _ => String::new(),
            });
        let blocked = existing.is_some_and(|(data, id)| matches!(&data.fields[id].value, Value::Bytes(span) if span.len() > VALUE_LIMIT)
            || matches!(&data.fields[id].value, Value::Text(text) if text.chars().nth(VALUE_LIMIT).is_some()));
        ui.value.set_text_unix2dos(&text);
        ui.value.set_readonly(blocked || !kind.has_input());
        ui.apply.set_enabled(!blocked);
    }

    fn folder(&mut self, ui: &Ui, folder: Option<usize>) {
        self.mode = Mode::Directory;
        self.folder = folder;
        self.selection = None;
        self.adding = false;
        self.page = 0;
        ui.filter.set_text("");
        self.refresh(ui, "");
    }

    fn enter(&mut self, ui: &Ui) {
        let (Some(save), Some(id)) = (&self.current, self.selection) else {
            return;
        };
        let field = &save.data.fields[id];
        if field.children.is_some() {
            self.folder(ui, Some(id));
        } else if let Value::Reference {
            target: Some(target),
            ..
        } = field.value
        {
            self.folder(ui, save.data.fields[target].parent);
            self.selection = Some(target);
            if let Some(index) = self.matched.iter().position(|&id| id == target) {
                self.page = index / PAGE_SIZES[ui.per_page.selection().unwrap_or(1)];
            }
            self.refresh(ui, "已定位引用对象");
        }
    }

    fn start_add(&mut self, ui: &Ui) {
        self.adding = true;
        ui.edit_path.set_text("");
        self.inspector(ui);
        ui.edit_path.set_focus();
    }

    fn apply(&mut self, ui: &Ui) {
        let Some(save) = &self.current else {
            return;
        };
        let Some(kind) = ui
            .format
            .selection()
            .and_then(|index| self.edit_kinds.get(index))
            .copied()
        else {
            return;
        };
        let mut text = ui.value.text();
        if let Some(id) = self.selection {
            if !self.adding && save.data.fields[id].kind == kind {
                let original = save.data.text(id, VALUE_LIMIT);
                if original.replace("\r\n", "\n") == text.replace("\r\n", "\n") {
                    text = original;
                }
            }
        }
        let result = if self.adding {
            save.data
                .add(self.folder, &ui.edit_path.text(), kind, &text)
                .map(Some)
        } else if let Some(id) = self.selection {
            if save.data.fields[id]
                .children
                .as_ref()
                .is_some_and(|c| !c.is_empty())
                && kind != save.data.fields[id].kind
                && !ui.confirm("转换变量类型？", "转换后会移除这个变量的子项。")
            {
                return;
            }
            save.data.change(id, kind, &text)
        } else {
            return;
        };
        match result {
            Ok(Some(data)) => self.commit(
                ui,
                data,
                if self.adding {
                    "已新增变量"
                } else {
                    "已应用修改"
                },
            ),
            Ok(None) => ui.status.set_text("变量值没有变化"),
            Err(error) => ui.status.set_text(&error),
        }
    }

    fn delete(&mut self, ui: &Ui) {
        let (Some(save), Some(id)) = (&self.current, self.selection) else {
            return;
        };
        if !ui.confirm("删除变量？", &sol::clip(&save.data.path(id), 240)) {
            return;
        }
        match save.data.delete(id) {
            Ok(data) => {
                self.selection = None;
                self.commit(ui, data, "已删除变量");
            }
            Err(error) => ui.status.set_text(&error),
        }
    }

    fn commit(&mut self, ui: &Ui, data: Sol, message: &str) {
        let save = self.current.as_mut().unwrap();
        let old = std::mem::replace(&mut save.data, data);
        self.folder = self.folder.and_then(|id| {
            let name = &old.fields[id].name;
            save.data
                .fields
                .get(id)
                .filter(|f| f.children.is_some() && &f.name == name)
                .map(|_| id)
                .or_else(|| save.data.find(&old.path(id)))
        });
        self.selection = self.selection.filter(|&id| {
            id < save.data.fields.len() && old.fields[id].name == save.data.fields[id].name
        });
        self.undo.push_back((old.bytes, save.revision));
        while self.undo.len() > 18
            || self
                .undo
                .iter()
                .map(|(bytes, _)| bytes.len())
                .sum::<usize>()
                > 96 * 1024 * 1024
        {
            self.undo.pop_front();
        }
        self.revision += 1;
        save.revision = self.revision;
        self.adding = false;
        self.refresh(ui, message);
    }

    fn undo(&mut self, ui: &Ui) {
        let (Some((bytes, revision)), Some(save)) = (self.undo.pop_back(), &mut self.current)
        else {
            return;
        };
        match Sol::parse(bytes) {
            Ok(data) => {
                self.folder = self.folder.and_then(|id| data.find(&save.data.path(id)));
                self.selection = None;
                self.adding = false;
                save.data = data;
                save.revision = revision;
                self.refresh(ui, "已撤销上一步");
            }
            Err(error) => ui.status.set_text(&error),
        }
    }

    fn scan(&mut self, ui: &Ui, root: Option<PathBuf>) {
        if self.scan_busy {
            return;
        }
        let (writer, reader) = mpsc::channel();
        let notify = ui.notice.sender();
        self.scan_busy = true;
        self.scan_result = Some(reader);
        ui.scan_default.set_enabled(false);
        ui.scan_folder.set_enabled(false);
        ui.status.set_text("正在扫描磁盘上的 .sol 文件…");
        std::thread::spawn(move || {
            let roots = root
                .map(|dir| vec![dir])
                .unwrap_or_else(disk::default_roots);
            let _ = writer.send(disk::scan(roots));
            notify.notice();
        });
    }

    fn scanned(&mut self, ui: &Ui) {
        self.scan_busy = false;
        ui.scan_folder.set_enabled(true);
        ui.scan_default.set_enabled(true);
        let Some(result) = self
            .scan_result
            .take()
            .and_then(|reader| reader.try_recv().ok())
        else {
            ui.status.set_text("扫描未完成，请重试");
            return;
        };
        self.scanned = result.files;
        self.scanned.sort_by(|left, right| {
            let a = left.file_name().unwrap_or_default().to_string_lossy();
            let b = right.file_name().unwrap_or_default().to_string_lossy();
            natural(&a.to_lowercase(), &b.to_lowercase()).then_with(|| left.cmp(right))
        });
        self.scan_page = 0;
        ui.scan_filter.set_text("");
        self.scan_page(ui);
        let truncated = if result.truncated {
            " · 达到扫描上限，请缩小范围"
        } else {
            ""
        };
        let skipped = if result.skipped > 0 {
            format!(" · {} 个项目无法读取", result.skipped)
        } else {
            String::new()
        };
        ui.status.set_text(&format!(
            "找到 {} 个 .sol 文件{skipped}{truncated}",
            self.scanned.len()
        ));
    }

    fn scan_page(&mut self, ui: &Ui) {
        let query = ui.scan_filter.text().trim().to_lowercase();
        let found = self
            .scanned
            .iter()
            .enumerate()
            .filter(|(_, file)| file.to_string_lossy().to_lowercase().contains(&query))
            .map(|(index, _)| index)
            .collect::<Vec<_>>();
        let pages = found.len().div_ceil(SCAN_PAGE).max(1);
        self.scan_page = self.scan_page.min(pages - 1);
        let start = self.scan_page * SCAN_PAGE;
        self.scan_rows = found[start..(start + SCAN_PAGE).min(found.len())].to_vec();
        ui.scan_list.clear();
        for &index in &self.scan_rows {
            let path = &self.scanned[index];
            ui.scan_list.insert_items_row(
                None,
                &[
                    path.file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .as_ref(),
                    path.parent().unwrap().to_string_lossy().as_ref(),
                ],
            );
        }
        ui.scan_range.set_text(&format!(
            "{}/{} 页 · {} 个",
            self.scan_page + 1,
            pages,
            found.len()
        ));
        ui.scan_path.set_text("");
        ui.scan_previous.set_enabled(self.scan_page > 0);
        ui.scan_next.set_enabled(self.scan_page + 1 < pages);
        ui.scan_open.set_enabled(false);
        ui.reveal.set_enabled(false);
    }

    fn scanned_path<'a>(&'a self, ui: &Ui) -> Option<&'a Path> {
        let index = *self.scan_rows.get(ui.scan_list.selected_item()?)?;
        Some(&self.scanned[index])
    }
}

enum SortKey {
    Number(f64),
    Bool(bool),
    Text(String),
    Empty,
}

impl SortKey {
    fn value(data: &Sol, id: usize) -> Self {
        match &data.fields[id].value {
            Value::Boolean(value) => Self::Bool(*value),
            Value::Number(value) if !value.is_nan() => Self::Number(*value),
            Value::Integer(value) => Self::Number(*value as f64),
            Value::Text(text) => Self::Text(sol::clip(text, 240).to_lowercase()),
            Value::Reference { index, .. } => Self::Number(*index as f64),
            Value::Bytes(range) => Self::Number(range.len() as f64),
            Value::None => data.fields[id]
                .children
                .as_ref()
                .map(|children| Self::Number(children.len() as f64))
                .unwrap_or(Self::Empty),
            Value::Number(_) => Self::Empty,
        }
    }

    fn rank(&self) -> usize {
        match self {
            Self::Number(_) => 0,
            Self::Bool(_) => 1,
            Self::Text(_) => 2,
            Self::Empty => 3,
        }
    }

    fn cmp(&self, other: &Self) -> Ordering {
        match (self, other) {
            (Self::Number(a), Self::Number(b)) => a.total_cmp(b),
            (Self::Bool(a), Self::Bool(b)) => a.cmp(b),
            (Self::Text(a), Self::Text(b)) => natural(a, b),
            _ => self.rank().cmp(&other.rank()),
        }
    }
}

struct SortOrder {
    key: SortKey,
    ascending: bool,
}

impl Ord for SortOrder {
    fn cmp(&self, other: &Self) -> Ordering {
        let order = self.key.cmp(&other.key);
        if self.ascending
            || matches!(self.key, SortKey::Empty)
            || matches!(other.key, SortKey::Empty)
        {
            order
        } else {
            order.reverse()
        }
    }
}
impl PartialOrd for SortOrder {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}
impl PartialEq for SortOrder {
    fn eq(&self, other: &Self) -> bool {
        self.cmp(other) == Ordering::Equal
    }
}
impl Eq for SortOrder {}

fn natural(left: &str, right: &str) -> Ordering {
    let mut a = left.as_bytes();
    let mut b = right.as_bytes();
    while let (Some(&one), Some(&two)) = (a.first(), b.first()) {
        if one.is_ascii_digit() && two.is_ascii_digit() {
            let count_a = a.iter().take_while(|c| c.is_ascii_digit()).count();
            let count_b = b.iter().take_while(|c| c.is_ascii_digit()).count();
            let first_a = a[..count_a]
                .iter()
                .position(|&c| c != b'0')
                .unwrap_or(count_a);
            let first_b = b[..count_b]
                .iter()
                .position(|&c| c != b'0')
                .unwrap_or(count_b);
            let order = (count_a - first_a)
                .cmp(&(count_b - first_b))
                .then_with(|| a[first_a..count_a].cmp(&b[first_b..count_b]));
            if !order.is_eq() {
                return order;
            }
            a = &a[count_a..];
            b = &b[count_b..];
        } else {
            let order = one.cmp(&two);
            if !order.is_eq() {
                return order;
            }
            a = &a[1..];
            b = &b[1..];
        }
    }
    a.len().cmp(&b.len())
}

fn selected_scan(ui: &Ui, state: &mut State) {
    if let Some(path) = state.scanned_path(ui).map(Path::to_path_buf) {
        state.open(ui, path);
    }
}

fn reveal(ui: &Ui, state: &State) {
    if let Some(dir) = state.scanned_path(ui).and_then(Path::parent) {
        if !dir.is_dir() {
            ui.status
                .set_text("这个文件夹已移动或无法访问，请重新扫描。");
            return;
        }
        let Some(windows) = std::env::var_os("SystemRoot").map(PathBuf::from) else {
            ui.status.set_text("无法定位 Windows 文件资源管理器。");
            return;
        };
        if let Err(error) = std::process::Command::new(windows.join("explorer.exe"))
            .arg(dir)
            .spawn()
        {
            ui.status.set_text(&format!("无法打开目录：{error}"));
        }
    }
}

fn on_event(
    ui: &Ui,
    state: &mut State,
    event: nwg::Event,
    data: nwg::EventData,
    handle: nwg::ControlHandle,
) {
    use nwg::Event as E;
    match event {
        E::OnMinMaxInfo if handle == ui.window.handle => data.on_min_max().set_min_size(850, 660),
        E::OnResize if handle == ui.window.handle => ui.layout(),
        E::OnWindowClose if handle == ui.window.handle => {
            if state.dirty()
                && !ui.confirm("关闭编辑器？", "当前存档还有未导出的修改。要关闭编辑器吗？")
            {
                if let nwg::EventData::OnWindowClose(close) = data {
                    close.close(false);
                }
            } else {
                nwg::stop_thread_dispatch();
            }
        }
        E::OnFileDrop if handle == ui.window.handle => {
            let paths = data.on_file_drop().files();
            if paths.len() == 1 {
                state.open(ui, PathBuf::from(&paths[0]));
            } else {
                ui.status.set_text("请一次拖入一个 .sol 文件");
            }
        }
        E::OnNotice if handle == ui.notice.handle => state.scanned(ui),
        E::OnListViewItemActivated if handle == ui.scan_list.handle => selected_scan(ui, state),
        E::OnListViewItemActivated if handle == ui.fields.handle => state.enter(ui),
        E::OnListViewItemChanged if handle == ui.fields.handle => {
            let (row, _, selected) = data.on_list_view_item_changed();
            if selected {
                state.selection = state.rows.get(row).copied();
                state.adding = false;
                state.inspector(ui);
            }
        }
        E::OnListViewItemChanged if handle == ui.scan_list.handle => {
            let folder = state.scanned_path(ui).and_then(Path::parent);
            ui.scan_path
                .set_text(&folder.map(Path::to_string_lossy).unwrap_or_default());
            ui.scan_open.set_enabled(folder.is_some());
            ui.reveal.set_enabled(folder.is_some());
        }
        E::OnListViewColumnClick if handle == ui.fields.handle => {
            let (_, column) = data.on_list_view_item_index();
            let index = state.mode_index();
            let ascending = !state.sort[index].is_some_and(|s| s.column == column && s.ascending);
            state.sort[index] = Some(Sort { column, ascending });
            state.page = 0;
            state.rebuild_fields(ui);
        }
        E::OnComboxBoxSelection if handle == ui.per_page.handle => {
            state.page = 0;
            state.field_page(ui);
        }
        E::OnComboxBoxSelection if handle == ui.format.handle => state.choose_type(ui),
        E::OnTextInput if handle == ui.filter.handle => {
            state.page = 0;
            state.rebuild_fields(ui);
        }
        E::OnTextInput if handle == ui.scan_filter.handle => {
            state.scan_page = 0;
            state.scan_page(ui);
        }
        E::OnTextInput if handle == ui.edit_path.handle && state.adding => {
            if let Some(save) = &state.current {
                let kind = ui
                    .format
                    .selection()
                    .and_then(|i| state.edit_kinds.get(i))
                    .copied();
                let types = save.data.add_types(state.folder, &ui.edit_path.text());
                if types != state.edit_kinds {
                    state.set_types(ui, types, kind);
                    if !kind.is_some_and(|kind| state.edit_kinds.contains(&kind)) {
                        state.choose_type(ui);
                    }
                }
            }
        }
        E::OnKeyPress if handle == ui.page.handle && data.on_key() == nwg::keys::RETURN => {
            state.page = ui
                .page
                .text()
                .parse::<usize>()
                .unwrap_or(1)
                .saturating_sub(1);
            state.field_page(ui);
        }
        E::OnButtonClick => {
            if handle == ui.open.handle {
                match ui.pick(nwg::FileDialogAction::Open, "打开 Flash 存档") {
                    Ok(Some(path)) => state.open(ui, path),
                    Ok(None) => {}
                    Err(error) => ui.status.set_text(&error.to_string()),
                }
            } else if handle == ui.export.handle {
                state.export(ui);
            } else if handle == ui.undo.handle {
                state.undo(ui);
            } else if handle == ui.scan_default.handle {
                state.scan(ui, None);
            } else if handle == ui.scan_folder.handle {
                match ui.pick(nwg::FileDialogAction::OpenDirectory, "选择存档文件夹") {
                    Ok(Some(path)) => state.scan(ui, Some(path)),
                    Ok(None) => {}
                    Err(error) => ui.status.set_text(&error.to_string()),
                }
            } else if handle == ui.scan_open.handle {
                selected_scan(ui, state);
            } else if handle == ui.reveal.handle {
                reveal(ui, state);
            } else if handle == ui.scan_previous.handle {
                state.scan_page = state.scan_page.saturating_sub(1);
                state.scan_page(ui);
            } else if handle == ui.scan_next.handle {
                state.scan_page += 1;
                state.scan_page(ui);
            } else if handle == ui.list.handle {
                state.mode = Mode::List;
                state.folder = None;
                state.page = 0;
                state.adding = false;
                state.refresh(ui, "");
            } else if handle == ui.directory.handle || handle == ui.root.handle {
                state.folder(ui, None);
            } else if handle == ui.up.handle {
                let parent = state
                    .folder
                    .and_then(|id| state.current.as_ref().unwrap().data.fields[id].parent);
                state.folder(ui, parent);
            } else if handle == ui.previous.handle {
                state.page = state.page.saturating_sub(1);
                state.field_page(ui);
            } else if handle == ui.next.handle {
                state.page += 1;
                state.field_page(ui);
            } else if handle == ui.go.handle {
                state.page = ui
                    .page
                    .text()
                    .parse::<usize>()
                    .unwrap_or(1)
                    .saturating_sub(1);
                state.field_page(ui);
            } else if handle == ui.add.handle {
                state.start_add(ui);
            } else if handle == ui.cancel.handle {
                state.adding = false;
                state.inspector(ui);
            } else if handle == ui.apply.handle {
                state.apply(ui);
            } else if handle == ui.delete.handle {
                state.delete(ui);
            } else if handle == ui.enter.handle {
                state.enter(ui);
            }
        }
        _ => {}
    }
}

#[allow(deprecated)]
pub fn run(initial: Option<PathBuf>) -> Result<(), String> {
    // Set process DPI before creating this application's first top-level window.
    unsafe {
        nwg::set_dpi_awareness();
    }
    nwg::init().map_err(|error| error.to_string())?;
    let _ = nwg::Font::set_global_family("Microsoft YaHei UI");
    let ui = Rc::new(Ui::new(true).map_err(|error| error.to_string())?);
    let state = Rc::new(RefCell::new(State::default()));
    let handler = {
        let state = state.clone();
        let ui_events = ui.clone();
        nwg::full_bind_event_handler(&ui.window.handle, move |event, data, handle| {
            if let Ok(mut state) = state.try_borrow_mut() {
                on_event(&ui_events, &mut state, event, data, handle);
            }
        })
    };
    {
        let mut state = state.borrow_mut();
        ui.layout();
        state.scan_page(&ui);
        ui.scan_range.set_text("尚未扫描");
        if let Some(initial) = initial {
            state.open(&ui, initial);
        } else {
            state.refresh(&ui, "");
        }
    }
    nwg::dispatch_thread_events();
    nwg::unbind_event_handler(&handler);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_controls_display_scan_results_and_edit_a_selected_save() {
        nwg::init().unwrap();
        let ui = Ui::new(false).unwrap();
        ui.layout();
        let dir = std::env::temp_dir().join(format!("wc-native-sol-ui-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("小游戏.sol");
        std::fs::write(
            &path,
            crate::tests::fixture(3, b"\x03a\x04\x01\0\x03b\x04\x03\0"),
        )
        .unwrap();
        let (sender, receiver) = mpsc::channel();
        let mut state = State {
            scan_result: Some(receiver),
            ..State::default()
        };
        sender.send(disk::scan(vec![dir.clone()])).unwrap();
        state.scanned(&ui);
        assert_eq!(ui.scan_list.len(), 1);
        ui.scan_list.select_item(0, true);
        selected_scan(&ui, &mut state);
        assert_eq!(ui.fields.len(), 2);

        state.sort[0] = Some(Sort {
            column: 2,
            ascending: false,
        });
        state.rebuild_fields(&ui);
        assert_eq!(state.rows, [1, 0]);
        state.selection = Some(1);
        state.inspector(&ui);
        ui.value.set_text("99");
        state.apply(&ui);
        assert_eq!(state.current.as_ref().unwrap().data.text(1, 80), "99");
        state.undo(&ui);
        assert_eq!(state.current.as_ref().unwrap().data.text(1, 80), "3");

        state.folder(&ui, None);
        state.start_add(&ui);
        ui.edit_path.set_text("progress.level");
        ui.value.set_text("2.5");
        state.apply(&ui);
        assert!(state
            .current
            .as_ref()
            .unwrap()
            .data
            .find("progress.level")
            .is_some());
        assert_eq!(ui.fields.len(), 3);
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
}
