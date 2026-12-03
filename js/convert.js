import { ArrowsMapError, describeExtras, nameType, readArrowsMap, writeBrowserMap } from "./arrows-map.js";
import { buildDiskette } from "./builder.js";
import { inputs, targetFor } from "./formats.js";

// Turns what the left pane holds into what the right pane shows. A map has to be decompressed
// first, which the browser only does asynchronously, so every conversion is a promise
export async function convert(source, input, output) {
    const format = inputs[input];
    switch (format.kind) {
        case "map": return convertMap(source, format.outputs[output]);
        case "hex": return convertHex(source, input, output);
        default: return compile(source, input, output);
    }
}

function compile(source, input, output) {
    const { render } = inputs[input].outputs[output];
    const { Compiler, builderConfig } = targetFor(input, output);
    const compiler = new Compiler(source);
    compiler.compile();

    const { lineOffsets } = compiler;
    const byteCount = compiler.bytes.length; // buildDiskette() pads and consumes the bytes

    if (compiler.errors.length > 0) {
        let errorMessage = `Compilation failed (${compiler.errors.length} error${compiler.errors.length > 1 ? "s" : ""})\n\n`;
        for (const error of compiler.errors)
            errorMessage += `Error at line ${error.position[0] + 1}, column ${error.position[1] + 1}: ${error.message}\n\n`;
        return { text: errorMessage, errors: compiler.errors, lineOffsets, byteCount };
    }

    if (byteCount === 0)
        return { text: "", errors: [], lineOffsets, byteCount };

    if (render === "hex")
        return { text: compiler.bytes.map(byte => "0x" + byte.toString(16).toUpperCase().padStart(2, "0")).join(", "), errors: [], lineOffsets, byteCount };

    return { text: buildDiskette(compiler.bytes, builderConfig), errors: [], lineOffsets, byteCount };
}

// A word of a HEX text: one byte, or a run of whole bytes written together, in the order they
// are written; either may have the 0x prefix. Whatever stands between the words, spaces, line
// breaks, commas or semicolons, only separates them
const hexWord = /^(?:0x)?([0-9a-f]{1,2}|(?:[0-9a-f]{2})+)$/i;

// The bytes go to the diskette as they are: nothing is compiled, so there are no lines of code
// behind them, but an error still names the place of its word
function convertHex(source, input, output) {
    const { Compiler, builderConfig } = targetFor(input, output);
    const bytes = [];
    const errors = [];

    source.split("\n").forEach((line, lineIndex) => {
        for (const match of line.matchAll(/[^\s,;]+/g)) {
            const word = match[0];
            const digits = word.match(hexWord)?.[1];
            if (digits == null)
                errors.push({ position: [lineIndex, match.index], message: `invalid byte '${word}'` });
            else if (digits.length <= 2)
                bytes.push(parseInt(digits, 16));
            else
                for (let i = 0; i < digits.length; i += 2)
                    bytes.push(parseInt(digits.substring(i, i + 2), 16));
        }
    });

    const byteCount = bytes.length;
    if (byteCount > Compiler.memorySize)
        errors.push({ position: [0, 0], message: "memory overflow" });

    if (errors.length > 0) {
        let errorMessage = `Conversion failed (${errors.length} error${errors.length > 1 ? "s" : ""})\n\n`;
        for (const error of errors.slice(0, listedProblems))
            errorMessage += `Error at line ${error.position[0] + 1}, column ${error.position[1] + 1}: ${error.message}\n\n`;
        if (errors.length > listedProblems)
            errorMessage += `... and ${errors.length - listedProblems} more\n`;
        return { text: errorMessage, errors, lineOffsets: [], byteCount };
    }

    return { text: byteCount === 0 ? "" : buildDiskette(bytes, builderConfig), errors: [], lineOffsets: [], byteCount };
}

// The output panel names this many problems one by one and counts the rest
const listedProblems = 50;

// The line of the error list for one thing the browser version cannot keep
function describeLoss(cell, version) {
    switch (cell.reason) {
        case "type": return `Unsupported arrow ${nameType(cell.type, version)} at (${cell.x}, ${cell.y})`;
        case "duplicate": return `Cell (${cell.x}, ${cell.y}) is written twice`;
        default: return `Arrow ${nameType(cell.type, version)} at (${cell.x}, ${cell.y}) ${describeExtras(cell)}, which the browser version cannot keep`;
    }
}

// A map has no lines of code behind its bytes: no line offsets, no banks, and its errors
// carry no position
async function convertMap(source, { strict }) {
    const empty = { errors: [], lineOffsets: [], byteCount: 0 };
    if (source.trim() === "")
        return { text: "", ...empty };

    let map;
    try {
        map = await readArrowsMap(source);
    } catch (error) {
        if (!(error instanceof ArrowsMapError))
            throw error;
        return { ...empty, text: `Conversion error\n\n${error.message}\n`, errors: [{ message: error.message }] };
    }

    const { text, unsupported } = writeBrowserMap(map.version, map.cells, strict);
    const problems = [
        ...map.repeatedChunks.map(([x, y]) => `Chunk (${x}, ${y}) is listed twice`),
        ...unsupported.map(cell => describeLoss(cell, map.version)),
        ...(map.trailing > 0 ? [`The map data goes on for ${map.trailing} byte${map.trailing > 1 ? "s" : ""} after the last chunk`] : [])
    ];
    if (problems.length > 0 && strict) {
        const errors = problems.map(message => ({ message }));
        let errorMessage = `Conversion error (${errors.length} item${errors.length > 1 ? "s" : ""} could not be saved in the browser version; `
            + "use \"soft\" output mode to convert the map as much as possible: unsupported arrows become question marks, everything else is dropped).\n\n";
        for (const error of errors.slice(0, listedProblems))
            errorMessage += error.message + "\n";
        if (errors.length > listedProblems)
            errorMessage += `... and ${errors.length - listedProblems} more\n`;
        return { ...empty, text: errorMessage, errors };
    }

    return { ...empty, text };
}
