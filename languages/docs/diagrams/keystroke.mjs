// Generates keystroke.excalidraw. Colours as in editor-map.mjs.
import { homedir } from "node:os";
const { Diagram } = await import(`${homedir()}/.claude/skills/excalidraw-diagram/lib.mjs`);
const d = new Diagram();
d.title(0, 0, "KEYSTROKE", "What happens when you press a key: VimEditor.handle()");
const w = 260, h = 110, x = (i) => i * 345;
const y1 = 90, y2 = 300, y3 = 520, y4 = 740;
const G = { fill: "green", size: 16 }, B = { fill: "blue", size: 17 }, A = { fill: "amber", size: 16 };

const br = d.box(x(0), y1, w, h, "Browser keydown\nkeyOf() names the key:\n\"i\", \"<Esc>\", \"<C-n>\"", { fill: "white", size: 16 });
const open = d.box(x(1), y1, w, h, "1. Is the : line open,\nor a leader half typed?", G);
const onkey = d.box(x(2), y1, w, h, "2. onKey hooks\nthe completion popup\ntakes <Tab>, <C-n> …", A);
const lead = d.box(x(3), y1, w, h, "3. Is it the leader\nkey, in normal mode?", G);
const r1 = d.box(x(1), y2, w, 100, "the editor collects,\nruns or cancels it:\n:w, :12, \\F", G);
const r2 = d.box(x(2), y2, w, 80, "the hook has\nhandled it", A);
const r3 = d.box(x(3), y2, w, 80, "wait for the next key", G);
d.arrow(br, open); d.arrow(open, onkey, { label: "no" }); d.arrow(onkey, lead, { label: "no" });
d.arrow(open, r1, { label: "yes: stop" }); d.arrow(onkey, r2, { label: "consumed: stop" }); d.arrow(lead, r3, { label: "yes: stop" });

const vici = d.box(x(4), y1, w, h, "4. vici\nhandleKey(key)\nreturns effects", B);
d.arrow(lead, vici, { label: "no" });
const eff = d.box(x(4), y3, w, h, "5. For each edit effect\nmove colours and diag-\nnostics; autoindent a\nnew line in insert mode", G);
d.arrow(vici, eff);
const ed = d.box(x(3), y3, w, h, "6. If the text changed\nonChange, then\nonEdit hooks", A);
const mode = d.box(x(2), y3, w, h, "7. If the mode changed\nonModeChange hooks", A);
const draw = d.box(x(1), y3, w, h, "8. Redraw\ntext, caret,\nstatus line", G);
const rend = d.box(x(0), y3, w, h, "9. onRender hooks", A);
d.arrow(eff, ed); d.arrow(ed, mode); d.arrow(mode, draw); d.arrow(draw, rend);
const hl = d.box(x(3), y4, w, 90, "Later: highlight(text)\nreturns new colours,\nand the view redraws", A);
d.arrow(ed, hl, { dashed: true });
d.text(0, y4, "Amber steps call the host page's code, or an attached feature such as completion.\nA : in normal mode goes to vici, which answers with a prompt effect that opens the : line.\nAutoindent types its spaces through handleKey, so undo and \".\" treat them as typed.\nMarkdownEditor first takes <Tab> and <S-Tab> in normal mode to move between table cells.", { size: 17 });
d.save("keystroke.excalidraw");
