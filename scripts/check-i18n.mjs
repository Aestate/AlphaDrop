// Check every shipped translation and direct t("…") reference without starting Tauri.
import ts from "typescript";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";

const parse = (path) =>
  ts.createSourceFile(
    path,
    readFileSync(path, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
const slots = (s) => Array.from(s.matchAll(/\{(\w+)\}/g), (m) => m[1]).sort();
const dictionary = new Map();
for (const file of readdirSync("src/locales").filter((name) =>
  name.endsWith(".ts"),
)) {
  const ast = parse(join("src/locales", file));
  function check(node) {
    if (ts.isPropertyAssignment(node)) {
      const key = node.name.text;
      const text = node.initializer.text;
      assert(text?.trim(), file + " — " + key);
      assert.deepEqual(slots(key), slots(text), file + " — " + key);
      if (dictionary.has(key))
        assert.equal(
          dictionary.get(key),
          text,
          "Conflicting translations for " + key,
        );
      dictionary.set(key, text);
    }
    ts.forEachChild(node, check);
  }
  check(ast);
}
let calls = 0;
for (const file of readdirSync("src", { recursive: true }).filter((name) =>
  /\.tsx?$/.test(name),
)) {
  const ast = parse(join("src", file));
  function check(node) {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "t"
    ) {
      const [source, values] = node.arguments;
      if (source && ts.isStringLiteralLike(source)) {
        calls++;
        const key = source.text;
        assert(dictionary.has(key), file + " — missing key " + key);
        if (!values || ts.isObjectLiteralExpression(values)) {
          const supplied =
            values?.properties.map((p) => p.name?.text).sort() ?? [];
          assert.deepEqual(
            supplied,
            [...new Set(slots(key))],
            file + " — " + key,
          );
        }
      }
    }
    ts.forEachChild(node, check);
  }
  check(ast);
}
console.log(
  "Validated " +
    dictionary.size +
    " messages and " +
    calls +
    " literal translation calls.",
);
