import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { inArabic, MESSAGES } from "./messages-ar.ts";

const src = join(dirname(fileURLToPath(import.meta.url)), "../..");

function sources(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !name.includes(".test.") ? [path] : [];
  });
}

/** The text of a message with {} for every value in it. */
function templates(e: ts.Expression): string[] {
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return [e.text];
  if (ts.isTemplateExpression(e)) return [e.head.text + e.templateSpans.map((s) => `{}${s.literal.text}`).join("")];
  if (ts.isConditionalExpression(e)) return [...templates(e.whenTrue), ...templates(e.whenFalse)];
  if (ts.isParenthesizedExpression(e)) return templates(e.expression);
  return [];
}

/** Every message a PlantError is made with. */
function messagesOfTheBooks(): Set<string> {
  const found = new Set<string>();
  for (const file of sources(src)) {
    const tree = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node) => {
      const text = ts.isNewExpression(node) && node.expression.getText() === "PlantError" ? node.arguments?.[1] : undefined;
      if (text) for (const t of templates(text)) found.add(t);
      ts.forEachChild(node, visit);
    };
    visit(tree);
  }
  return found;
}

describe("messages in Arabic", () => {
  it("has the Arabic of every message", () => {
    const known = new Set(MESSAGES.map(([en]) => en));
    const all = messagesOfTheBooks();
    assert.ok(all.size > 250);
    assert.deepEqual([...all].filter((en) => !known.has(en)), []);
  });

  it("puts every value of a message in its Arabic once", () => {
    for (const [en, ar] of MESSAGES) {
      const values = en.split("{}").length - 1;
      const used = [...ar.matchAll(/\{(\d)\}/g)].map((m) => Number(m[1])).sort();
      assert.deepEqual(used, Array.from({ length: values }, (_, i) => i + 1), en);
      assert.match(ar, /[\u0600-\u06FF]/, en);
    }
  });

  it("never takes a message for a shorter one", () => {
    for (const [en, ar] of MESSAGES) {
      let [n, said] = [0, en];
      while (said.includes("{}")) said = said.replace("{}", `7${++n}`);
      assert.equal(inArabic(said), ar.replace(/\{(\d)\}/g, "7$1"), en);
    }
  });

  it("finds the message and turns what is inside it", () => {
    assert.equal(inArabic("Month 2026-03 is closed. Nothing can be added to it."), "شهر 2026-03 مقفل. لا يمكن إضافة شيء إليه.");
    assert.equal(
      inArabic("This wood was already used by kiln run 5 (10 tons), the count of 2026-03-02 (1.5 tons), and there is not enough other wood. You can still correct its price, supplier, unloading and weight."),
      "هذا الخشب استُخدم بالفعل في: التشغيلة 5 (10 طن)، جرد 2026-03-02 (1.5 طن)، ولا يوجد خشب آخر يكفي. يمكنك تصحيح السعر والمورد والتفريغ والوزن.",
    );
    assert.equal(inArabic("The shop cash box would end 12.50 EGP below zero."), "خزنة المحل ستصبح أقل من صفر بمقدار 12.50 ج.م.");
    const names = new Map([["Lemon", "ليمون"]]);
    assert.equal(inArabic("Type the market price of a 20 kg bag of Lemon first.", names), "اكتب سعر السوق لكيس 20 كجم من ليمون أولًا.");
    assert.equal(inArabic("Something else"), "Something else");
  });
});
