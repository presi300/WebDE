//! How the set-up menu looks: sections on the left, the chosen one's items on
//! the right with what the selected one means below, and popups over them.
//! Only the terminal's own colours, so it suits light and dark ones.

use ratatui::Frame;
use ratatui::layout::{Constraint, Layout, Position, Rect};
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::{Block, Clear, List, ListItem, ListState, Paragraph, Wrap};

use super::menu::{App, Input, Kind, Popup};

/// Smaller than this, the menu can't be read.
const SMALLEST: (u16, u16) = (60, 16);
/// Characters a value gets, however long its title.
const LEAST_VALUE: usize = 10;
/// Lines for what the selected item means.
const HELP_LINES: u16 = 4;

const ACCENT: Style = Style::new().fg(Color::Cyan);
const DIM: Style = Style::new().add_modifier(Modifier::DIM);
const BOLD: Style = Style::new().add_modifier(Modifier::BOLD);
const SELECTED: Style = Style::new().add_modifier(Modifier::REVERSED);

/// `text` in at most `width` characters.
fn cut(text: &str, width: usize) -> String {
    if text.chars().count() <= width {
        return text.into();
    }
    text.chars().take(width.saturating_sub(1)).chain(['…']).collect()
}

pub fn draw(f: &mut Frame, app: &mut App) {
    let area = f.area();
    if area.width < SMALLEST.0 || area.height < SMALLEST.1 {
        f.render_widget(Paragraph::new("Make the terminal larger to see the menu.").wrap(Wrap { trim: true }), area);
        return;
    }
    let [top, middle, bottom] = Layout::vertical([Constraint::Length(1), Constraint::Min(1), Constraint::Length(1)]).areas(area);
    let left = app.sections.iter().map(|s| s.title.chars().count()).max().unwrap_or(0) as u16 + 4;
    let [sections, right] = Layout::horizontal([Constraint::Length(left), Constraint::Min(1)]).areas(middle);
    let [items, help] = Layout::vertical([Constraint::Min(1), Constraint::Length(HELP_LINES + 2)]).areas(right);

    f.render_widget(Paragraph::new(Span::styled(" WebDE setup", BOLD)), top);
    f.render_widget(Paragraph::new(format!("for {} ", app.system.user)).right_aligned().style(DIM), top);
    draw_sections(f, app, sections);
    draw_items(f, app, items);

    let item = app.current();
    let text = if app.message.is_empty() { app.unavailable(item).map_or(item.help.clone(), |why| format!("{} {why}", item.help)) } else { app.message.clone() };
    let style = if app.message.is_empty() { Style::new() } else { Style::new().fg(Color::Yellow) };
    f.render_widget(Paragraph::new(text).style(style).wrap(Wrap { trim: true }).block(Block::bordered().border_style(DIM)), help);

    let keys = match &app.popup {
        None if app.in_items => " ↑↓ move   Enter change   R default   ← back   S review and save   Q quit",
        None => " ↑↓ move   Enter open   S review and save   Q quit",
        Some(Popup::Edit { .. } | Popup::Password { .. }) => " Enter accept   Ctrl+U clear   Esc cancel",
        Some(Popup::Choose { .. }) => " ↑↓ move   Enter choose   Esc cancel",
        Some(Popup::Check { .. }) => " ↑↓ move   Space turn on or off   Enter accept   Esc cancel",
        Some(Popup::Review { .. }) => " Enter save and run   ↑↓ scroll   Esc back",
        Some(Popup::Leave) => " Y quit   any other key: back",
    };
    f.render_widget(Paragraph::new(keys).style(DIM), bottom);
    draw_popup(f, app, area);
}

fn frame(title: &str, focused: bool) -> Block<'_> {
    Block::bordered().title(format!(" {title} ")).border_style(if focused { ACCENT } else { DIM })
}

fn draw_sections(f: &mut Frame, app: &App, area: Rect) {
    let rows = app.sections.iter().map(|s| ListItem::new(format!(" {}", s.title)));
    let style = if app.in_items { BOLD } else { SELECTED };
    let list = List::new(rows).highlight_style(style).block(frame("Menu", !app.in_items));
    f.render_stateful_widget(list, area, &mut ListState::default().with_selected(Some(app.section)));
}

fn draw_items(f: &mut Frame, app: &App, area: Rect) {
    let section = &app.sections[app.section];
    let width = area.width.saturating_sub(4) as usize;
    let rows = section.items.iter().map(|item| {
        let changed = app.is_changed(item);
        let title = format!("{} {}", if changed { "*" } else { " " }, item.title);
        // The value gets what the title leaves, but some in any case.
        let title = cut(&title, width.saturating_sub(LEAST_VALUE + 2));
        let value = cut(&app.shown(item), width.saturating_sub(title.chars().count() + 2));
        let gap = " ".repeat(width.saturating_sub(title.chars().count() + value.chars().count()));
        let style = if app.unavailable(item).is_some() { DIM } else { Style::new() };
        let of_value = if changed { ACCENT.add_modifier(Modifier::BOLD) } else if matches!(item.kind, Kind::Note(_)) { DIM } else { ACCENT };
        ListItem::new(Line::from(vec![Span::raw(title), Span::raw(gap), Span::styled(value, of_value), Span::raw(" ")])).style(style)
    });
    let list = List::new(rows).highlight_style(if app.in_items { SELECTED } else { Style::new() }).block(frame(section.title, app.in_items));
    f.render_stateful_widget(list, area, &mut ListState::default().with_selected(app.in_items.then_some(app.item)));
}

/// A place for a popup in the middle, `height` lines inside it.
fn middle(area: Rect, height: u16) -> Rect {
    let width = area.width.saturating_sub(6).min(90);
    let height = (height + 2).min(area.height.saturating_sub(2));
    Rect { x: area.x + (area.width - width) / 2, y: area.y + (area.height - height) / 2, width, height }
}

/// A line being typed, scrolled so that the cursor shows.
fn draw_input(f: &mut Frame, input: &Input, hidden: bool, area: Rect) {
    let width = area.width.saturating_sub(1) as usize;
    let skip = input.at.saturating_sub(width);
    let shown: String = input.text.chars().skip(skip).take(width).map(|c| if hidden { '•' } else { c }).collect();
    f.render_widget(Paragraph::new(shown), area);
    f.set_cursor_position(Position::new(area.x + (input.at - skip) as u16, area.y));
}

fn draw_popup(f: &mut Frame, app: &mut App, area: Rect) {
    let title = app.current().title.clone();
    let error = |f: &mut Frame, text: &str, area: Rect| f.render_widget(Paragraph::new(text.to_string()).style(Style::new().fg(Color::Red)).wrap(Wrap { trim: true }), area);
    match &mut app.popup {
        None => {}
        Some(Popup::Edit { input, error: e }) => {
            let area = middle(area, 4);
            f.render_widget(Clear, area);
            let block = frame(&title, true);
            let [line, _, below] = Layout::vertical([Constraint::Length(1), Constraint::Length(1), Constraint::Min(0)]).areas(block.inner(area));
            f.render_widget(block, area);
            draw_input(f, input, false, line);
            error(f, e, below);
        }
        Some(Popup::Password { input, first, error: e }) => {
            let area = middle(area, 5);
            f.render_widget(Clear, area);
            let block = frame("WebDE password", true);
            let [label, line, _, below] = Layout::vertical([Constraint::Length(1), Constraint::Length(1), Constraint::Length(1), Constraint::Min(0)]).areas(block.inner(area));
            f.render_widget(block, area);
            f.render_widget(Paragraph::new(if first.is_some() { "The same password again:" } else { "New password, at least 8 characters:" }), label);
            draw_input(f, input, true, line);
            error(f, e, below);
        }
        Some(Popup::Choose { rows, at }) => {
            let labels: Vec<String> = rows.iter().map(|(_, l)| format!(" {l}")).collect();
            draw_list(f, &title, labels, *at, area);
        }
        Some(Popup::Check { rows, at }) => {
            let labels: Vec<String> = rows.iter().map(|(_, l, on)| format!(" [{}] {l}", if *on { "x" } else { " " })).collect();
            draw_list(f, &title, labels, *at, area);
        }
        Some(Popup::Review { lines, scroll }) => {
            let text: Vec<Line> = lines.iter().map(|l| Line::raw(l.clone())).collect();
            let text = Paragraph::new(text).wrap(Wrap { trim: false });
            let inside = area.width.saturating_sub(8).min(88);
            // (Words wrap early, so a long one may take a line more.)
            let height = lines.iter().map(|l| l.chars().count() as u16 / inside.max(1)).map(|more| if more > 0 { more + 2 } else { 1 }).sum::<u16>();
            let area = middle(area, height.min(area.height));
            f.render_widget(Clear, area);
            f.render_widget(text.scroll((*scroll, 0)).block(frame("Save these changes?", true)), area);
        }
        Some(Popup::Leave) => {
            let area = middle(area, 1);
            f.render_widget(Clear, area);
            f.render_widget(Paragraph::new("Quit without saving your changes?").block(frame("Quit", true)), area);
        }
    }
}

fn draw_list(f: &mut Frame, title: &str, labels: Vec<String>, at: usize, area: Rect) {
    let area = middle(area, labels.len() as u16);
    f.render_widget(Clear, area);
    let width = area.width.saturating_sub(2) as usize;
    let list = List::new(labels.into_iter().map(|l| cut(&l, width))).highlight_style(SELECTED).block(frame(title, true));
    f.render_stateful_widget(list, area, &mut ListState::default().with_selected(Some(at)));
}
