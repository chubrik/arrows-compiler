import * as v1Docs from "./asm-v1/docs.js";
import * as v1Reference from "./asm-v1/reference.js";
import * as v2Docs from "./asm-v2/docs.js";
import * as v2Reference from "./asm-v2/reference.js";
import { targets } from "./targets.js";

// What the left pane may hold, and what the right pane may show for it. An assembly input is
// a language (its reference tables and instruction docs make the dialect); each of its outputs
// names the target computer that does the work: the compiler with its memory model, the port docs of
// its devices and the diskette format of its memory. The HEX input takes the bytes of a program
// compiled elsewhere: they name no computer, so the output picks one among all of them. The map
// input takes a map saved in the Steam version, and its outputs differ in whether what the
// browser version cannot keep stops the conversion
export const inputs = {
    "asm-v1": {
        label: "Assembly · Chubrik v1",
        kind: "asm",
        reference: v1Reference,
        docs: v1Docs,
        outputs: {
            "diskette": { label: "Diskette · Chubrik v1 · 256 B", target: "v1-chubrik-256b", render: "diskette" },
            "hex": { label: "HEX", target: "v1-chubrik-256b", render: "hex" }
        }
    },
    "asm-v2": {
        label: "Assembly · Chubrik v2",
        kind: "asm",
        reference: v2Reference,
        docs: v2Docs,
        outputs: {
            // largerMemory: the diskette of the same computer with a bigger memory, for a program
            // that does not fit this one
            "diskette": { label: "Diskette · Chubrik v2 · 1 KB", target: "v2-chubrik-1kb", render: "diskette", largerMemory: "32k" },
            "32k": { label: "Diskette · Chubrik v2 · 32 KB", target: "v2-chubrik-32kb", render: "diskette" },
            "acidnnk": { label: "Diskette · Acidnnk · 1 KB", target: "v2-acidnnk-1kb", render: "diskette", largerMemory: "acidnnk-32k" },
            "acidnnk-32k": { label: "Diskette · Acidnnk · 32 KB", target: "v2-acidnnk-32kb", render: "diskette" },
            "moseev": { label: "Diskette · Moseev · 1 KB", target: "v2-moseev-1kb", render: "diskette" },
            // The bytes belong to the architecture and are the same for every computer the program
            // fits in; the widest memory keeps the limit out of the way
            "hex": { label: "HEX", target: "v2-chubrik-32kb", render: "hex" }
        }
    },
    "hex": {
        label: "HEX",
        kind: "hex",
        defaultOutput: "diskette", // the same as for the assembly of the v2 computer
        outputs: {
            "v1": { label: "Diskette · Chubrik v1 · 256 B", target: "v1-chubrik-256b" },
            "diskette": { label: "Diskette · Chubrik v2 · 1 KB", target: "v2-chubrik-1kb", largerMemory: "32k" },
            "32k": { label: "Diskette · Chubrik v2 · 32 KB", target: "v2-chubrik-32kb" },
            "acidnnk": { label: "Diskette · Acidnnk · 1 KB", target: "v2-acidnnk-1kb", largerMemory: "acidnnk-32k" },
            "acidnnk-32k": { label: "Diskette · Acidnnk · 32 KB", target: "v2-acidnnk-32kb" },
            "moseev": { label: "Diskette · Moseev · 1 KB", target: "v2-moseev-1kb" }
        }
    },
    "map": {
        label: "Steam Map",
        kind: "map",
        outputs: {
            "map": { label: "Browser Map", strict: true },
            "soft": { label: "Browser Map (soft)", strict: false }
        }
    }
};

export const defaultInput = "asm-v2";

// The output a bare link means: the first one of the input, unless the input names another
export function defaultOutput(input) {
    return inputs[input].defaultOutput ?? Object.keys(inputs[input].outputs)[0];
}

export function targetFor(input, output) {
    return targets[inputs[input].outputs[output].target];
}

// The input names the dialect, the computer of the output compiles it and names the devices.
// A map and a HEX text have no dialect: the page gives them a bare field instead of the code
// editor
export function dialectFor(input, output) {
    const { kind, reference, docs } = inputs[input];
    if (kind !== "asm")
        return null;
    const target = targetFor(input, output);
    return {
        Compiler: target.Compiler,
        reference,
        docs: { instructionDocs: docs.instructionDocs, dbDoc: docs.dbDoc, bankDoc: docs.bankDoc, portDocs: target.portDocs }
    };
}

// Whether a text is bytes, by its opening alone: it starts with a byte or a run of whole bytes
// in the 0x notation, which is how the HEX output writes them and how no program and no map
// can start
export function looksLikeHex(text) {
    return /^\s*0x(?:[0-9a-f]{1,2}|(?:[0-9a-f]{2})+)(?![0-9a-z_])/i.test(text);
}

// The HEX output for bytes that turned up in another input: the diskette of the computer chosen
// there. A HEX output there names no diskette, so the first diskette of that input stands in
export function hexOutputFor(input, output) {
    const outputs = Object.values(inputs[input].outputs);
    const chosen = inputs[input].outputs[output];
    const { target } = chosen.render === "hex" ? outputs.find(({ render }) => render === "diskette") : chosen;
    const hexOutputs = inputs["hex"].outputs;
    return Object.keys(hexOutputs).find(key => hexOutputs[key].target === target) ?? defaultOutput("hex");
}

// The input and output a link asks for (its in= and out= parameters), with the defaults filling
// in whatever it leaves out
export function resolveConversion(params) {
    let input = params.get("in");
    let output = params.get("out");
    if (!(input in inputs))
        input = defaultInput;
    if (!(output in inputs[input].outputs))
        output = defaultOutput(input);
    return { input, output };
}
