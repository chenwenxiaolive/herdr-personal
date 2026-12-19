import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, run, props, updates, layout, nextCommand, spaces, machines, checking, readTextFile, appHome, exec } from "herdr";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar shows either Spaces and Agents, or the focus list (personal-focus): a stack in the layout.
const focusing = () => find(layout(), "sidebar-lists")?.active === "focus";
const switchSidebar = () => run("layout.select", { stack: "sidebar-lists", child: focusing() ? "lists" : "focus" });

const selectedMachine = () => spaces().find(space => space.active)?.machine ?? null;
const quotaInterval = 5 * 60 * 1000;

function resetLabel(reset, now) {
  if (!reset) return "";
  const minutes = Math.ceil((reset * 1000 - now) / 60000);
  if (minutes <= 0) return "待刷新";
  if (minutes < 60) return `${minutes}分后`;
  if (minutes < 24 * 60) return `${Math.ceil(minutes / 60)}时后`;
  return `${Math.ceil(minutes / 1440)}天后`;
}

export default class WorkspaceChrome extends View {
  init(_props, cx) {
    // Only the brand bar's copy takes `personal-chrome.sidebar`; the footer's has nothing to switch.
    if (props()?.footer) {
      this.quota = new Map();
      this.pending = new Set();
      if (!checking()) {
        this.refreshQuota(cx);
        cx.timer.every(2000, cx => this.refreshQuota(cx));
      }
      return;
    }
    cx.spawn(async (cx) => {
      for (;;) {
        if (await nextCommand() === "sidebar") switchSidebar();
        cx.notify();
      }
    });
  }

  close() { this.closed = true; }

  refreshQuota(cx) {
    const on = selectedMachine();
    const cached = this.quota.get(on);
    const now = Date.now();
    const offline = on !== null && machines().find(m => m.name === on)?.layout !== "ready";
    if (offline) this.quota.delete(on);
    if (!offline && !this.pending.has(on) && (!cached || now - cached.at >= quotaInterval)) {
      this.pending.add(on);
      cx.spawn(async cx => {
        let groups = [];
        try {
          this.reader ??= await readTextFile(`${appHome()}/mods/personal-chrome/quota.py`);
          if (this.reader) {
            const out = await exec("python3", ["-c", this.reader], { on, timeout: 35000 });
            if (out.code === 0) groups = JSON.parse(out.stdout);
          }
        } catch { /* A disconnected host or unavailable CLI has no quota to show. */ }
        this.pending.delete(on);
        if (this.closed) return;
        this.quota.set(on, { at: Date.now(), groups });
        if (selectedMachine() === on) {
          this.refreshQuota(cx);
          cx.notify();
        }
      });
    }
    const groups = offline ? [] : (cached?.groups ?? []);
    const height = Math.min(280, 68 + (groups.length
      ? groups.reduce((sum, g) => sum + 19 + g.rows.length * 17, 0) : 19));
    if (this.footerHeight !== height) {
      this.footerHeight = height;
      run("layout.resize", { id: "sidebar-footer", px: height });
    }
    const minute = Math.floor(now / 60000);
    if (this.minute !== minute || this.machine !== on || this.offline !== offline) {
      this.minute = minute;
      this.machine = on;
      this.offline = offline;
      cx.notify();
    }
  }

  quotaPanel(t) {
    const on = selectedMachine(), now = Date.now();
    const offline = on !== null && machines().find(m => m.name === on)?.layout !== "ready";
    const sample = offline ? null : this.quota.get(on);
    const groups = sample?.groups ?? [];
    const status = offline ? "机器未连接" : sample ? "暂无可读额度" : "正在读取…";
    const row = item => {
      const expired = item.reset && item.reset * 1000 <= now;
      const color = item.used >= 90 ? t.ansi1 : item.used >= 70 ? t.ansi3 : t.ansi4;
      return h_flex().h(17).flex_none().gap(4).items_center().text_size(11)
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(item.label))
        .child(div().w("20%").h(4).rounded(2).bg(t.border)
          .when(!expired && item.used > 0, el => el.child(div().w(`${item.used}%`).h(4).rounded(2).bg(color))))
        .child(div().w(28).text_right().text_color(t.foreground).child(expired ? "—" : `${item.used}%`))
        .child(div().w(39).text_right().text_color(t.dim).child(resetLabel(item.reset, now)));
    };
    return v_flex().flex_1().min_h(0).px(5)
      .child(h_flex().h(19).flex_none().gap(6).items_center().text_size(11)
        .child(div().text_color(t.muted).child("已用额度"))
        .child(div().min_w(0).truncate().text_color(t.dim).child(on ?? "本机")))
      .child(v_flex().id("quota-list").flex_1().min_h(0).overflow_y_scroll()
        .when(!groups.length, el => el.child(div().text_size(11).text_color(t.dim).child(status)))
        .children(groups.map(group => v_flex().flex_none()
          .child(h_flex().h(19).gap(5).items_center().text_size(12)
            .child(div().font_medium().text_color(t.foreground).child(group.name))
            .when(Boolean(group.plan), el => el.child(div().text_size(11).text_color(t.dim)
              .child(group.plan.replace(/_/g, " ")))))
          .children(group.rows.map(row)))));
  }

  render() {
    const t = theme();
    if (props()?.footer) {
      const row = (id, icon, label, action) => h_flex().id(id).relative().h(30).px(8).gap(8).items_center().rounded(8)
        .role("button").accessibility_label(label)
        .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click(action).child(h_flex().size(18).flex_none().items_center().justify_center()
          .child(svg(`mods/personal-chrome/${icon}.svg`).size(16)))
        .child(div().flex_1().min_w(0).truncate().child(label));
      return v_flex().size_full().bg(t.chrome).border_t(1).border_color(t.border).px(8).pt(4).pb(6).text_size(13)
        .child(this.quotaPanel(t))
        .child(row("settings", "settings", "Settings", () => run("app.settings"))
          .when(Boolean(updates().app.ready), el => el.child(div().size(6).rounded_full().bg(t.accent))));
    }
    // Room for the macOS window buttons (layout traffic_lights), a place to drag the window, and the
    // sidebar toggle at its right edge; while the sidebar is hidden, personal-tabs shows it after the buttons.
    const focus = focusing();
    return h_flex().id("brand").size_full().bg(t.chrome).pr(10).gap(2).items_center().justify_end()
      .child(div().id("sidebar-mode").size(26).flex_none().flex().items_center().justify_center().rounded(6)
        .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
        .role("button").accessibility_label(focus ? "Show spaces" : "Show focus list")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click(switchSidebar)
        .child(svg(`mods/workspace-chrome/${focus ? "layers" : "circle-check"}.svg`).size(14)))
      .child(div().id("sidebar-toggle").size(26).flex_none().flex().items_center().justify_center().rounded(6)
        .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
        .role("button").accessibility_label("Hide sidebar")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click(() => run("layout.toggle", { id: "sidebar" }))
        .child(svg("mods/workspace-chrome/sidebar.svg").size(14)));
  }
}
