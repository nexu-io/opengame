import type { Plugin } from "postcss";
import selectorParser from "postcss-selector-parser";
import valueParser from "postcss-value-parser";

const scope = selectorParser().astSync(':where([data-od-product="game"])').first.first;
const host = selectorParser().astSync("[data-motion-ui]").first.first;

export function productCss(): Plugin {
  return {
    postcssPlugin: "game:product-css",
    Once(root) {
      const names = new Map<string, string>();
      root.walkAtRules((rule) => {
        if (/^(?:-webkit-)?keyframes$/i.test(rule.name)) names.set(rule.params, "game-" + rule.params);
        else if (rule.name === "property") names.set(rule.params, "--game-" + rule.params.slice(2));
        else return;
        rule.params = names.get(rule.params)!;
      });
      root.walkDecls((decl) => {
        if (names.has(decl.prop)) decl.prop = names.get(decl.prop)!;
        if (!decl.value.includes("var(") && !/(?:^|-)(?:animation(?:-name)?|transition(?:-property)?)$/i.test(decl.prop)) return;
        const animation = /(?:^|-)animation(?:-name)?$/i.test(decl.prop);
        const parsed = valueParser(decl.value);
        parsed.walk((node) => {
          if (node.type !== "word" || !names.has(node.value)) return;
          if (animation || node.value.startsWith("--")) node.value = names.get(node.value)!;
        });
        decl.value = parsed.toString();
      });
      root.walkRules((rule) => {
        for (let parent = rule.parent; parent && parent.type !== "root"; parent = parent.parent) {
          if (parent.type === "rule" || (parent.type === "atrule" && /keyframes$/i.test(parent.name))) return;
        }
        const selectors = selectorParser().astSync(rule.selector);
        selectors.walkPseudos((node) => {
          if (node.value === ":root") node.replaceWith(host.clone());
        });
        selectors.walkTags((node) => {
          if (node.value === "html" || node.value === "body") node.replaceWith(host.clone());
        });
        selectors.each((selector) => {
          const first = selector.first;
          if (first.type === "nesting" || first.toString() === scope.toString()) return;
          if (first.type === "attribute" && first.attribute === "data-od-product" &&
              first.operator === "=" && first.value === "game") return;
          selector.prepend(selectorParser.combinator({ value: " " }));
          selector.prepend(scope.clone());
        });
        rule.selector = selectors.toString();
      });
    },
  };
}
