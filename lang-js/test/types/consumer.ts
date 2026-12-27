import { LanguageService, Refusal, secondariesWanted, treeLanguages, type Tree } from "@dbalmain/vici-lang";
import { format } from "@dbalmain/vici-lang/format";
import { highlight, loadPackage } from "@dbalmain/vici-lang/highlight";
import { parseDoc, parseRootWithStatus, Unsupported } from "@dbalmain/vici-lang/parse";

const service = new LanguageService(new URL("https://shop.example/data/"));
const tree: Tree = await service.parse("a = 1\n", "python", { injections: false });
const languages: Set<string> = treeLanguages(tree);
const rules = await service.highlightFor("python");
const scopes: string[] = rules === null ? [] : highlight(tree, new Map([["python", rules]])).map((span) => span.scope);
const indent: number | null | undefined = (await service.syntaxOf("python"))?.indent;

try {
  const text: string = format(tree, new Map([["python", await service.packageFor("python")]]), 80);
  loadPackage(JSON.parse(text));
} catch (error) {
  if (!(error instanceof Refusal)) throw error;
}

const source = new TextEncoder().encode("a = 1\n");
const blob = await service.blobFor("python");
try {
  const again: Tree = parseDoc(blob, "python", source);
  const dirty: boolean = parseRootWithStatus(blob, source).dirty;
  console.log(again.root.type, dirty, languages, scopes, indent, secondariesWanted());
} catch (error) {
  if (!(error instanceof Unsupported)) throw error;
}
