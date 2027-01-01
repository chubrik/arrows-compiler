import { dialectFor } from "./formats.js";
import { stripBom } from "./text.js";

// Everything the editor knows about one assembly dialect, bundled; the page picks the
// current pack through setConversion, matching the compiler that fills the output panel
function dialectPack(Compiler, { argTypeNames, commands, instructions, registers, keywords, reserved }, docs) {
    return {
        Compiler, argTypeNames, commands, instructions, registers, keywords, docs,
        reservedNames: new Set([...instructions, ...registers, ...keywords, ...reserved])
    };
}

// The pack of an input/output pair is built once; the input names the dialect, the output names
// the computer whose compiler and devices the hints describe
const dialects = new Map();

function dialectOf(input, output) {
    const key = input + "/" + output;
    if (!dialects.has(key)) {
        const { Compiler, reference, docs } = dialectFor(input, output);
        dialects.set(key, dialectPack(Compiler, reference, docs));
    }
    return dialects.get(key);
}

let dialect;

const monacoBase = "https://cdn.jsdelivr.net/npm/monaco-editor@0.52.2/min/";
const languageId = "arrows-asm";
const tabSize = 4;

let loading = null;
let registered = false;

// The loader tag used to stand in the page head, so every visitor paid for Monaco; the simple
// editor must not, and the megabytes are fetched only once this editor is actually chosen
function loadMonaco() {
    return loading ??= new Promise((resolve, reject) => {
        // Monaco workers can't be loaded cross-origin directly, so proxy them
        // through a data: URL that importScripts the CDN worker.
        self.MonacoEnvironment = {
            getWorkerUrl: () => "data:text/javascript;charset=utf-8," + encodeURIComponent(
                `self.MonacoEnvironment = { baseUrl: "${monacoBase}" };\n` +
                `importScripts("${monacoBase}vs/base/worker/workerMain.js");`)
        };

        const script = document.createElement("script");
        script.src = monacoBase + "vs/loader.js";
        script.onload = () => {
            require.config({ paths: { vs: monacoBase + "vs" } });
            require(["vs/editor/editor.main"], () => resolve(window.monaco));
        };
        script.onerror = () => {
            loading = null; // the CDN may answer by the time the user tries again
            script.remove();
            reject(new Error("Monaco Editor is unreachable"));
        };
        document.head.appendChild(script);
    });
}

export async function createMonacoEditor(container, initialValue, theme, input, output) {
    const monaco = await loadMonaco();
    dialect = dialectOf(input, output);

    // The providers belong to the language, not to the editor: registering them again after
    // a switch back from the simple editor would answer every request twice
    if (!registered) {
        registerLanguage(monaco);
        registerCompletion(monaco);
        registerDefinition(monaco);
        registerHover(monaco);
        registerOccurrences(monaco);
        registerReferences(monaco);
        registerRename(monaco);
        registerFolding(monaco);
        registered = true;
    } else
        applyTokenizer(monaco); // the previous editor may have spoken the other dialect

    const editor = monaco.editor.create(container, {
        value: initialValue,
        language: languageId,
        theme: themeName(theme),
        fontFamily: "ui-monospace, Consolas, Menlo, monospace",
        fontSize: 14,
        minimap: { enabled: false },
        rulers: [lineWidth],
        automaticLayout: true,
        scrollBeyondLastLine: false,
        tabSize,
        insertSpaces: true,
        detectIndentation: false,
        wordBasedSuggestions: "off",
        bracketPairColorization: { enabled: false }, // an assembly program has no brackets
        showFoldingControls: "always" // the banks are few, let their arrows be visible
    });

    // The compiler and the URL hash expect LF regardless of platform
    editor.getModel().setEOL(monaco.editor.EndOfLineSequence.LF);

    const pasteHandlers = [];
    normalizePastes(monaco, editor, pasteHandlers);
    outdentAtCaret(monaco, editor);

    return {
        getValue: () => editor.getValue(),

        getPosition: () => {
            const { lineNumber, column } = editor.getPosition();
            return { line: lineNumber, column };
        },

        goToPosition: (line, column) => {
            const position = { lineNumber: line, column };
            editor.setPosition(position);
            editor.revealPositionInCenterIfOutsideViewport(position);
            editor.focus();
        },

        focus: () => editor.focus(),
        onChange: (handler) => editor.onDidChangeModelContent(handler),
        onPaste: (handler) => pasteHandlers.push(handler),
        setTheme: (theme) => monaco.editor.setTheme(themeName(theme)),
        setConversion: (input, output) => {
            dialect = dialectOf(input, output);
            applyTokenizer(monaco);
        },
        setErrors: (errors) => setErrorMarkers(monaco, editor, errors),
        setBankBoundaries: (lineOffsets, byteCount) => updateBankBoundaries(editor, lineOffsets, byteCount),

        dispose: () => {
            // The editor leaves the page at once but is disposed a moment later: right after a
            // change of the text (a paste, say) Monaco is still computing on it, and disposing
            // the editor then makes it cancel that work with a rejection nobody catches. The editor
            // goes before its model, which the features still running would otherwise miss
            editor.getDomNode().remove();
            const model = editor.getModel();
            setTimeout(() => {
                editor.dispose();
                model.dispose();
            }, 1000);
            // The zones and the collections belong to the editor that is going away
            bankZoneIds = [];
            overflowDecorations = null;
            longLineDecorations = null;
            bankFoldingRanges = [];
        }
    };
}

// The page keeps the theme; Monaco only needs to know which of the two it draws with
function themeName(theme) {
    return theme === "light" ? "arrows-light" : "arrows-dark";
}

function setErrorMarkers(monaco, editor, errors) {
    const model = editor.getModel();
    const markers = errors.map(({ position: [line, column], message }) => {
        const start = model.validatePosition({ lineNumber: line + 1, column: column + 1 });
        const word = model.getWordAtPosition(start);
        return {
            severity: monaco.MarkerSeverity.Error,
            message,
            startLineNumber: start.lineNumber,
            startColumn: word?.startColumn ?? start.column,
            endLineNumber: start.lineNumber,
            endColumn: word?.endColumn ?? start.column + 1
        };
    });
    monaco.editor.setModelMarkers(model, "arrows", markers);
}

// Shift+Tab pulls the whole line back to the previous tab stop, wherever the caret stands;
// this one takes away only the spaces the caret sits behind, the way the simple editor does.
// A selection still goes to the built-in outdent, which shifts every line of it
function outdentAtCaret(monaco, editor) {
    editor.addAction({
        id: "arrows.outdent-at-caret",
        label: "Outdent at the caret",
        keybindings: [monaco.KeyMod.Shift | monaco.KeyCode.Tab],
        run: () => {
            const selections = editor.getSelections();
            if (selections.some(selection => !selection.isEmpty())) {
                editor.trigger("keyboard", "editor.action.outdentLines", null);
                return;
            }
            const model = editor.getModel();
            const edits = [];
            const carets = [];
            for (const selection of selections) {
                const { lineNumber, column } = selection.getPosition();
                const width = (column - 1) % tabSize || tabSize;
                const start = Math.max(1, column - width);
                const spaces = model.getValueInRange(new monaco.Range(lineNumber, start, lineNumber, column))
                    .match(/ *$/)[0].length;
                if (spaces > 0)
                    edits.push({ range: new monaco.Range(lineNumber, column - spaces, lineNumber, column), text: "" });
                carets.push(new monaco.Selection(lineNumber, column - spaces, lineNumber, column - spaces));
            }
            if (edits.length > 0)
                editor.executeEdits("outdent-at-caret", edits, carets);
        }
    });
}

// The pasted code is cleaned up in place: the undo history and the caret survive, which
// replacing the whole text would not allow
function normalizePastes(monaco, editor, pasteHandlers) {
    editor.onDidPaste((event) => {
        const model = editor.getModel();
        const pasted = model.getValueInRange(event.range);

        // Whether the paste landed in an empty editor: a whole program arriving at once is
        // not the same to the page as a snippet dropped into one
        const lastLine = model.getLineCount();
        const outside = model.getValueInRange(new monaco.Range(1, 1, event.range.startLineNumber, event.range.startColumn))
            + model.getValueInRange(new monaco.Range(event.range.endLineNumber, event.range.endColumn, lastLine, model.getLineMaxColumn(lastLine)));
        for (const handler of pasteHandlers)
            handler({ wasEmpty: outside.trim() === "" });
        if (pasted.includes("\uFEFF"))
            editor.executeEdits("strip-bom", [{ range: event.range, text: stripBom(pasted) }]);

        // Trim the trailing whitespace on every line
        const trims = [];
        for (let i = 1; i <= model.getLineCount(); ++i) {
            const line = model.getLineContent(i);
            const trailing = line.match(/[ \t]+$/);
            if (trailing)
                trims.push({
                    range: new monaco.Range(i, line.length - trailing[0].length + 1, i, line.length + 1),
                    text: ""
                });
        }
        if (trims.length > 0)
            editor.executeEdits("trim-trailing", trims);

        // After a paste the document should end with exactly one newline
        const value = model.getValue();
        const trailing = value.match(/\n*$/)[0].length;
        if (trailing !== 1) {
            const start = model.getPositionAt(value.length - trailing);
            const end = model.getPositionAt(value.length);
            editor.executeEdits("normalize-eol", [{
                range: new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column),
                text: "\n"
            }]);
        }

        // Monaco has already scrolled to where the paste ended, a line above the newline just
        // appended; this handler runs after everything the paste set in motion, so the last
        // word on where to look is ours
        editor.revealPosition(editor.getPosition());
    });
}

const bankSize = 128;
const lineWidth = 100;

let bankZoneIds = [];
let overflowDecorations = null;
let longLineDecorations = null;
let bankFoldingRanges = [];
let bankFoldingChanged = null;

// The memory banks are the only foldable regions of an assembly program
function registerFolding(monaco) {
    bankFoldingChanged = new monaco.Emitter();
    monaco.languages.registerFoldingRangeProvider(languageId, {
        onDidChange: bankFoldingChanged.event,
        provideFoldingRanges: () => bankFoldingRanges
    });
}

// Draw a separator line between the lines of code where a 128-byte memory bank boundary passes,
// and mark the statements whose bytes span such a boundary
function updateBankBoundaries(editor, lineOffsets, byteCount) {
    const model = editor.getModel();
    const boundaries = [];
    const overflows = [];

    // A program fitting into the default 256 addresses needs no banking at all
    if (byteCount > 2 * bankSize) {
        let nextBoundary = bankSize;
        let firstByteLine = -1;
        for (let i = 0; i < lineOffsets.length; ++i) {
            const [line, offset] = lineOffsets[i];
            while (offset >= nextBoundary) {
                boundaries.push({ afterLineNumber: findBoundaryLine(model, line + 1), bank: nextBoundary / bankSize });
                nextBoundary += bankSize;
            }

            const end = i + 1 < lineOffsets.length ? lineOffsets[i + 1][1] : byteCount;
            if (end > offset) {
                // The common part starts where the first byte is emitted, leaving the constants above
                if (firstByteLine < 0)
                    firstByteLine = line;

                // A statement whose bytes span a bank boundary: either the layout above has shifted,
                // or the data legitimately runs across the boundary — the hover names the exact spot
                if (Math.floor(offset / bankSize) !== Math.floor((end - 1) / bankSize))
                    overflows.push({ line: line + 1, start: offset, last: end - 1 });
            }
        }
        if (firstByteLine >= 0)
            boundaries.unshift({ afterLineNumber: findBoundaryLine(model, firstByteLine + 1), bank: 0 });
    }
    // Several boundaries land at the same spot when a statement spans a whole bank;
    // keep only the last one, naming the bank the following code actually starts in
    for (let i = boundaries.length - 1; i > 0; --i)
        if (boundaries[i].afterLineNumber === boundaries[i - 1].afterLineNumber)
            boundaries.splice(i - 1, 1);

    markOverflows(editor, model, overflows);
    markLongLines(editor, model);

    // Each bank is a foldable region, starting with its header comments; so is the common part.
    // Without boundaries there is nothing to fold: an assembly program has no other structure
    bankFoldingRanges = [];
    for (let i = -1; boundaries.length > 0 && i < boundaries.length; ++i) {
        const end = i + 1 < boundaries.length ? findFoldEndAbove(model, boundaries[i + 1].afterLineNumber) : findFoldEnd(model);
        const start = findFoldStart(model, i < 0 ? 1 : boundaries[i].afterLineNumber + 1, end);
        if (end > start)
            bankFoldingRanges.push({ start, end });
    }
    // Monaco asks for the ranges sooner than this rebuild happens, so tell it they are ready
    bankFoldingChanged.fire();

    const caretLine = editor.getPosition().lineNumber;
    const caretTop = editor.getTopForLineNumber(caretLine);

    // Rebuilt from scratch on every change: caching by the boundaries alone would let a zone
    // that got out of sync with the text survive any number of edits
    editor.changeViewZones((accessor) => {
        for (const id of bankZoneIds)
            accessor.removeZone(id);
        bankZoneIds = boundaries.map(({ afterLineNumber, bank }) => {
            const domNode = document.createElement("div");
            domNode.className = "bank-boundary";
            domNode.textContent = bank === 0 ? "COMMON" : `BANK ${bank}`;
            return accessor.addZone({ afterLineNumber, heightInPx: 18, domNode });
        });
    });

    // A separator appearing above the caret pushes it down by its height, and the editor has
    // scrolled to the caret long before that: follow the shift, or typing at the bottom edge
    // drops the caret out of sight — and the text jumps under the eye either way
    const shift = editor.getTopForLineNumber(caretLine) - caretTop;
    if (shift !== 0)
        editor.setScrollTop(editor.getScrollTop() + shift);
}

// The ruler is easy to miss when the long line is far off screen, so the overview ruler keeps
// a mark of its own — on the left right and in grey, as a remark rather than a warning
function markLongLines(editor, model) {
    const monaco = window.monaco;
    const decorations = [];
    for (let line = 1; line <= model.getLineCount(); ++line) {
        const length = model.getLineLength(line);
        const over = length - lineWidth;
        if (over > 0)
            decorations.push({
                range: new monaco.Range(line, lineWidth + 1, line, length + 1),
                options: {
                    inlineClassName: "long-line",
                    hoverMessage: {
                        value: `This line runs ${over} character${over > 1 ? "s" : ""} past the ${lineWidth}-column width.`
                    },
                    overviewRuler: { color: "#5f5f5f", position: monaco.editor.OverviewRulerLane.Right }
                }
            });
    }
    if (longLineDecorations)
        longLineDecorations.set(decorations);
    else
        longLineDecorations = editor.createDecorationsCollection(decorations);
}

function markOverflows(editor, model, overflows) {
    const monaco = window.monaco;
    const decorations = [];
    for (const { line, start, last } of overflows) {
        const column = model.getLineMaxColumn(line);
        decorations.push({
            range: new monaco.Range(line, column, line, column),
            options: {
                after: {
                    content: "out of bank bounds",
                    inlineClassName: "bank-overflow",
                    inlineClassNameAffectsLetterSpacing: true // the class changes the font size
                },
                showIfCollapsed: true // the range is empty, it only marks the end of the line
            }
        });
        // A decoration carrying injected text draws no overview ruler mark, so it takes a separate one
        decorations.push({
            range: new monaco.Range(line, 1, line, column),
            options: {
                hoverMessage: {
                    value: "The bytes of this statement cross a bank boundary: they start in "
                        + `${bankAreaName(start)} at \`0x${formatHex(start)}\` `
                        + `and end in ${bankAreaName(last)} at \`0x${formatHex(last)}\`.`
                },
                overviewRuler: { color: "#ffc107", position: monaco.editor.OverviewRulerLane.Right }
            }
        });
    }
    if (overflowDecorations)
        overflowDecorations.set(decorations);
    else
        overflowDecorations = editor.createDecorationsCollection(decorations);
}

// The blank line right above a separator belongs to neither block: the fold stops before it,
// so a folded block keeps that line visible as a gap under itself. Of several blank lines only
// the last one is spared; with none, the fold reaches the separator as before
function findFoldEndAbove(model, boundaryLine) {
    // A separator at the very top of the file sits after line 0, which has no content to read
    return boundaryLine > 0 && model.getLineContent(boundaryLine).trim() === "" ? boundaryLine - 1 : boundaryLine;
}

// The trailing empty lines belong to no bank: folded, the file still ends with a line to type on
function findFoldEnd(model) {
    let end = model.getLineCount();
    while (end > 1 && model.getLineContent(end).trim() === "")
        --end;
    return end;
}

// A folded region shows its first line, so skip the leading ruler comments like ";====":
// the header text below them is what the reader needs to see
function findFoldStart(model, start, end) {
    while (start < end && !/\p{L}/u.test(model.getLineContent(start)))
        ++start;
    return start;
}

function bankAreaName(offset) {
    return offset < bankSize ? "the common part" : "bank " + Math.floor(offset / bankSize);
}

// A line holding nothing but a label: it belongs to the statement below it
const labelOnlyPattern = /^[a-zA-Z_]\w*[ \t]*:[ \t]*(?:;.*)?$/;

// The separator sticks to the bank's header: walk up over the labels, comments and
// blank lines preceding the statement, then back down over the blank ones,
// so the separator lands right before the header comments, if any
function findBoundaryLine(model, statementLine) {
    let top = statementLine;
    while (top > 1) {
        const text = model.getLineContent(top - 1).trim();
        if (text !== "" && !text.startsWith(";") && !labelOnlyPattern.test(text))
            break;
        --top;
    }
    while (top < statementLine && model.getLineContent(top).trim() === "")
        ++top;
    return top - 1;
}

// The token lists differ between the dialects, so a conversion switch installs the tokenizer anew;
// Monaco re-tokenizes every open model when the provider is replaced
function applyTokenizer(monaco) {
    monaco.languages.setMonarchTokensProvider(languageId, {
        defaultToken: "",
        instructions: dialect.instructions,
        registers: dialect.registers,
        keywords: dialect.keywords,
        tokenizer: {
            root: [
                [/;.*/, "comment"],
                [/^([ \t]*)([a-zA-Z_]\w*)(?=[ \t]*:)/, ["white", "label"]],
                [/^([ \t]*)([a-zA-Z_]\w*)(?=[ \t]+(?:db|equ)\b)/, ["white", "label"]],
                // The name a ".bank" defines takes the colour of the other definitions
                ...(dialect.Compiler.banking ? [
                    [/(\.bank)([ \t]+)([a-zA-Z_]\w*)/, ["directive", "white", "label"]],
                    [/\.bank(?!\w)/, "directive"]
                ] : []),
                [/[a-zA-Z_]\w*/, {
                    cases: {
                        "@instructions": "keyword",
                        "@registers": "register",
                        "@keywords": "directive",
                        "@default": "identifier"
                    }
                }],
                [/\d\w*/, "number"],
                [/"(?:[^"\\]|\\.)*"/, "string"],
                [/"(?:[^"\\]|\\.)*$/, "string.invalid"],
                [/[+\-]/, "operator"],
                [/[,:]/, "delimiter"],
                [/\$/, "number"],
                [/[ \t\r]+/, "white"]
            ]
        }
    });
}

function registerLanguage(monaco) {
    monaco.languages.register({ id: languageId });

    monaco.languages.setLanguageConfiguration(languageId, {
        comments: { lineComment: ";" },
        autoClosingPairs: [{ open: "\"", close: "\"" }],
        surroundingPairs: [{ open: "\"", close: "\"" }]
    });

    applyTokenizer(monaco);

    monaco.editor.defineTheme("arrows-dark", {
        base: "vs-dark",
        inherit: true,
        rules: [
            { token: "register", foreground: "9CDCFE" },
            { token: "directive", foreground: "C586C0" },
            { token: "label", foreground: "DCDCAA" },
            { token: "string.invalid", foreground: "F44747" }
        ],
        colors: {
            "editor.background": "#1e1e1e",
            "editorRuler.foreground": "#2d2d2d"
        }
    });

    // The same four tokens in the colours the light theme of the editor uses for them
    monaco.editor.defineTheme("arrows-light", {
        base: "vs",
        inherit: true,
        rules: [
            { token: "register", foreground: "001080" },
            { token: "directive", foreground: "AF00DB" },
            { token: "label", foreground: "795E26" },
            { token: "string.invalid", foreground: "CD3131" }
        ],
        colors: {
            "editor.background": "#ffffff",
            "editorRuler.foreground": "#e5e5e5"
        }
    });
}

function registerCompletion(monaco) {
    monaco.languages.registerCompletionItemProvider(languageId, {
        provideCompletionItems: (model, position) => {
            const line = model.getLineContent(position.lineNumber).substring(0, position.column - 1);
            // No suggestions inside comments and strings
            if (line.includes(";") || (line.split("\"").length - 1) % 2 === 1)
                return { suggestions: [] };

            const word = model.getWordUntilPosition(position);
            const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
            const item = (label, kind, detail, sortText) =>
                ({ label, kind, detail, range, sortText, insertText: label });

            const beforeWord = line.substring(0, word.startColumn - 1);
            const instructionItems = () => dialect.instructions.map(name =>
                item(name, monaco.languages.CompletionItemKind.Keyword, "instruction", name));

            // A dot starts a directive, and only at the start of a line; the name after ".bank"
            // is a new one, nothing to suggest
            if (beforeWord.endsWith("."))
                return {
                    suggestions: dialect.Compiler.banking && /^\s*\.$/.test(beforeWord)
                        ? [item("bank", monaco.languages.CompletionItemKind.Keyword, "directive", "bank")] : []
                };
            if (/^\s*\.bank\s+$/.test(beforeWord))
                return { suggestions: [] };

            // Start of a statement: a line start or right after a "label:"
            if (/^\s*$/.test(beforeWord) || /^\s*[a-zA-Z_]\w*\s*:\s*$/.test(beforeWord))
                return { suggestions: instructionItems() };

            // Second word after a name: "db" or "equ"
            const firstWord = beforeWord.match(/^\s*([a-zA-Z_]\w*)\s+$/);
            if (firstWord && !dialect.reservedNames.has(firstWord[1]))
                return {
                    suggestions: dialect.keywords.map(name =>
                        item(name, monaco.languages.CompletionItemKind.Keyword, "directive", name))
                };

            // Argument position: registers (except in db/equ values) and known names
            const suggestions = [];
            if (!/\b(?:db|equ)\b/.test(beforeWord))
                for (const name of dialect.registers)
                    suggestions.push(item(name, monaco.languages.CompletionItemKind.Variable, "register", "0" + name));
            for (const [name, info] of collectNames(monaco, model))
                suggestions.push(item(name, info.kind, info.detail, "1" + name));
            return { suggestions };
        },
        triggerCharacters: ["."]
    });
}

function registerDefinition(monaco) {
    monaco.languages.registerDefinitionProvider(languageId, {
        provideDefinition: (model, position) => {
            const word = nameAt(model, position);
            if (!word)
                return null;

            const info = collectNames(monaco, model).get(word.word);
            if (!info)
                return null;
            return {
                uri: model.uri,
                range: new monaco.Range(info.lineNumber, info.column, info.lineNumber, info.column + word.word.length)
            };
        }
    });
}

function registerHover(monaco) {
    monaco.languages.registerHoverProvider(languageId, {
        provideHover: (model, position) => {
            const prefix = model.getLineContent(position.lineNumber).substring(0, position.column - 1);
            if (prefix.includes(";") || (prefix.split("\"").length - 1) % 2 === 1)
                return null;

            const word = model.getWordAtPosition(position);
            if (!word)
                return null;
            const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
            const name = word.word;
            const markdown = (...values) => ({ range, contents: values.map(value => ({ value })) });

            if (dialect.instructions.includes(name)) {
                const doc = dialect.docs.instructionDocs[name];

                // Several opcodes may encode the same form; the first one is what the compiler
                // emits, and the alternatives are a specification detail the hover can spare
                const forms = new Map();
                for (const command of dialect.commands.filter(command => command.instruction === name)) {
                    const form = `${name} ${command.args.map(arg =>
                        dialect.argTypeNames[arg] === "addr" && name === "ldi" ? "value" : dialect.argTypeNames[arg]).join(", ")}`.trim();
                    if (!forms.has(form))
                        forms.set(form, command.opcode);
                }
                const width = Math.max(...[...forms.keys()].map(form => form.length));

                // Markdown hard break (two trailing spaces) keeps the variants close together
                const contents = [(doc.variants ?? [doc]).map(variant =>
                    `**${name}**${variant.signature ? " " + variant.signature : ""} — ${variant.text}`).join("  \n")];
                if (doc.flags)
                    contents.push(doc.flags === "–" ? "No effect on flags" : `Affects flags: ${doc.flags}`);
                contents.push("```arrows-asm\n" + [...forms].map(([form, opcode]) =>
                    `${form.padEnd(width)}  ; opcode 0x${formatHex(opcode)}`).join("\n") + "\n```");
                return markdown(...contents);
            }

            if (dialect.registers.includes(name))
                return markdown(`**${name}** — register`);
            if (name === "db")
                return markdown(dialect.docs.dbDoc);
            if (name === "equ")
                return markdown("**equ** — define a named constant");
            if (isDirective(model, position.lineNumber, word))
                return name === "bank" && dialect.docs.bankDoc ? markdown(dialect.docs.bankDoc) : null;

            const numberValue = parseNumberLiteral(name);
            if (numberValue != null)
                return markdown(`${numberValue} · 0x${formatHex(numberValue)} · ${formatBinary(numberValue)}`,
                    ...describePort(model, numberValue));

            const info = collectNames(monaco, model).get(name);
            if (!info)
                return null;
            const value = compiled(model).names[name];
            // A bank number is no address, so no port to describe either
            if (info.detail === "bank")
                return markdown(`**${name}** — memory bank` + (value != null ? ` ${value}` : ""));
            const kind = info.detail === "label" ? "label" : info.detail === "db" ? "db data" : "constant";
            const meaning = info.detail === "label" || info.detail === "db" ? "address" : "value";
            return markdown(`**${name}** — ${kind}`
                + (value != null ? `, ${meaning} ${value} · 0x${formatHex(value)}` : ""),
                ...describePort(model, value, info.detail === "db"));
        }
    });
}

function formatHex(value) {
    return value.toString(16).toUpperCase().padStart(2, "0");
}

function formatBinary(value) {
    return "0b" + value.toString(2).padStart(8, "0");
}

// A special port of the current computer. A db byte can land on the port itself: then the byte
// takes effect right as the diskette loads, and the hover explains what it does
function describePort(model, address, isData = false) {
    const port = dialect.docs.portDocs[address];
    if (!port)
        return [];
    const byte = isData ? compiled(model).bytes[address] : null;
    return byte == null || !port.describeLoaded ? [port.doc]
        : [port.doc, `Loaded ${formatBinary(byte)} — ${port.describeLoaded(byte)}`];
}

function parseNumberLiteral(text) {
    let match;
    if (match = text.match(/^0[xX]([0-9a-fA-F]+)$/))
        return parseInt(match[1], 16);
    if (match = text.match(/^0[bB]([01]+)$/))
        return parseInt(match[1], 2);
    if (match = text.match(/^0([0-7]+)$/))
        return parseInt(match[1], 8);
    if (/^[1-9]\d*$|^0$/.test(text))
        return parseInt(text, 10);
    return null;
}

function registerOccurrences(monaco) {
    monaco.languages.registerDocumentHighlightProvider(languageId, {
        provideDocumentHighlights: (model, position) => {
            const word = nameAt(model, position);
            if (!word)
                return null;
            const info = collectNames(monaco, model).get(word.word);
            return findOccurrences(monaco, model, word.word).map(range => ({
                range,
                kind: info && range.startLineNumber === info.lineNumber && range.startColumn === info.column
                    ? monaco.languages.DocumentHighlightKind.Write
                    : monaco.languages.DocumentHighlightKind.Read
            }));
        }
    });
}

function registerReferences(monaco) {
    monaco.languages.registerReferenceProvider(languageId, {
        provideReferences: (model, position) => {
            const word = nameAt(model, position);
            if (!word)
                return null;
            return findOccurrences(monaco, model, word.word).map(range => ({ uri: model.uri, range }));
        }
    });
}

function registerRename(monaco) {
    monaco.languages.registerRenameProvider(languageId, {
        provideRenameEdits: (model, position, newName) => {
            const word = nameAt(model, position);
            if (!word)
                return { edits: [], rejectReason: "You can only rename labels and constants" };
            if (!/^[a-zA-Z_]\w*$/.test(newName) || dialect.reservedNames.has(newName))
                return { edits: [], rejectReason: `'${newName}' is not a valid name` };
            return {
                edits: findOccurrences(monaco, model, word.word).map(range => ({
                    resource: model.uri,
                    textEdit: { range, text: newName },
                    versionId: model.getVersionId()
                }))
            };
        },
        resolveRenameLocation: (model, position) => {
            const word = nameAt(model, position);
            if (!word)
                return {
                    range: new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column),
                    text: "",
                    rejectReason: "You can only rename labels and constants"
                };
            return {
                range: new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn),
                text: word.word
            };
        }
    });
}

// A word at the position, unless it is a comment, a string, a number or a reserved name
function nameAt(model, position) {
    const prefix = model.getLineContent(position.lineNumber).substring(0, position.column - 1);
    if (prefix.includes(";") || (prefix.split("\"").length - 1) % 2 === 1)
        return null;

    const word = model.getWordAtPosition(position);
    if (!word || dialect.reservedNames.has(word.word) || /^\d/.test(word.word)
        || isDirective(model, position.lineNumber, word))
        return null;
    return word;
}

// The word of a directive such as ".bank": not a name, even where a label is called "bank" too
function isDirective(model, lineNumber, word) {
    return word.startColumn > 1 && model.getLineContent(lineNumber)[word.startColumn - 2] === ".";
}

// Blank out string literals and comments, preserving the column positions
function cleanLine(line) {
    return line
        .replace(/"(?:[^"\\]|\\.)*("|$)/g, match => " ".repeat(match.length))
        .replace(/;.*/, match => " ".repeat(match.length));
}

function findOccurrences(monaco, model, name) {
    const ranges = [];
    const pattern = new RegExp(`(?<![\\w.])${name}(?!\\w)`, "g"); // ".bank" is no use of a "bank" label
    for (let i = 1; i <= model.getLineCount(); ++i) {
        const line = cleanLine(model.getLineContent(i));
        let match;
        while (match = pattern.exec(line))
            ranges.push(new monaco.Range(i, match.index + 1, i, match.index + 1 + name.length));
    }
    return ranges;
}

// Completion, definition, hover and occurrences all ask for the same names, several times per
// keystroke; the model version tells when the previous answer still holds — unless the computer
// changed under the same text, hence the dialect in the key. The callers only read from the map
let namesCache = { versionId: -1, dialect: null, names: null };

function collectNames(monaco, model) {
    const versionId = model.getVersionId();
    if (namesCache.versionId === versionId && namesCache.dialect === dialect)
        return namesCache.names;

    const names = new Map();
    for (let i = 1; i <= model.getLineCount(); ++i) {
        const line = model.getLineContent(i);
        const add = (name, kind, detail, column = line.search(/\S/) + 1) =>
            names.set(name, { kind, detail, lineNumber: i, column });
        let match;
        if (dialect.Compiler.banking && (match = line.match(/^(\s*\.bank\s+)([a-zA-Z_]\w*)/))
            && !dialect.reservedNames.has(match[2]))
            add(match[2], monaco.languages.CompletionItemKind.Constant, "bank", match[1].length + 1);
        else if ((match = line.match(/^\s*([a-zA-Z_]\w*)\s*:/)) && !dialect.reservedNames.has(match[1]))
            add(match[1], monaco.languages.CompletionItemKind.Function, "label");
        else if ((match = line.match(/^\s*([a-zA-Z_]\w*)\s+db\b/)) && !dialect.reservedNames.has(match[1]))
            add(match[1], monaco.languages.CompletionItemKind.Variable, "db");
        else if ((match = line.match(/^\s*([a-zA-Z_]\w*)\s+equ\b\s*(.*)/)) && !dialect.reservedNames.has(match[1]))
            add(match[1], monaco.languages.CompletionItemKind.Constant, ("equ " + match[2]).trim());
    }
    namesCache = { versionId, dialect, names };
    return names;
}

// A hover asks the compiler for the addresses and the bytes several times while the model
// stands still; the compiler itself is the current dialect's, hence the dialect in the key
let compilerCache = { versionId: -1, dialect: null, compiler: null };

function compiled(model) {
    const versionId = model.getVersionId();
    if (compilerCache.versionId !== versionId || compilerCache.dialect !== dialect) {
        const compiler = new dialect.Compiler(model.getValue());
        compiler.compile();
        compilerCache = { versionId, dialect, compiler };
    }
    return compilerCache.compiler;
}
