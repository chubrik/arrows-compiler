import { cp1251map } from "./text.js";

const operators = ["+", "-"];

class Token {
    static INSTRUCTION = 0x0;
    static NUMBER = 0x1;
    static NAME = 0x2;
    static CHAR = 0x3;
    static REGISTER = 0x4;
    static EOF = 0x5;
    static KEYWORD = 0x6;
    static OPERATOR = 0x7;
    static STRING = 0x8;
    static RESERVED = 0x9;

    constructor(type, value, position, error = null) {
        this.type = type;
        this.value = value;
        this.position = position;
        this.error = error;
    }

    toString() {
        return this.type === Token.EOF ? "<eof>" : `'${this.value}'`;
    }
}

const whitespace = /^[^\S\n]$/; // including the BOM but excluding "\n", which is a token
const digit = /^[0-9]$/;
const letter = /^[a-z]$/i;

export function createCompiler({
    Args, commands, instructions, registers, keywords, reserved, memorySize, byteAddress,
    trackLineOffsets, banking = false
}) {
    // The common part takes the first 128 bytes, then every bank takes 128 bytes more
    const bankSize = 128;
    const maxBank = memorySize / bankSize - 1;

    class Tokenizer {
        line = 0;
        column = 0;
        offset = 0;

        constructor(source) {
            this.source = source;
        }

        get position() {
            return [this.line, this.column];
        }

        peekch() {
            return this.source[this.offset];
        }

        consume() {
            if (this.peekch() === "\n") {
                ++this.line;
                this.column = 0;
            } else
                ++this.column;
            ++this.offset;
        }

        lookahead(skipNewline = true) {
            const { offset, line, column } = this;
            const token = this.next(skipNewline);
            this.offset = offset;
            this.line = line;
            this.column = column;
            return token;
        }

        next(skipNewline = true) {
            while (whitespace.test(this.peekch()) || (skipNewline && this.peekch() === "\n") || this.peekch() === ";") {
                while (whitespace.test(this.peekch()) || (skipNewline && this.peekch() === "\n"))
                    this.consume();

                while (this.peekch() === ";") {
                    this.consume();
                    while (this.peekch() !== "\n" && this.peekch() != null)
                        this.consume();
                }
            }

            let ch = this.peekch();
            if (ch == null)
                return new Token(Token.EOF, null, this.position);
            else if (letter.test(ch) || ch === "_")
                return this.readName();
            else if (digit.test(ch))
                return this.readNumber();
            else if (ch === "\"")
                return this.readString();
            else {
                const { position } = this;
                this.consume();
                return new Token(operators.includes(ch) ? Token.OPERATOR : Token.CHAR, ch, position);
            }
        }

        readName() {
            const { position } = this;

            let name = "";

            let ch;
            while (letter.test(ch = this.peekch()) || digit.test(ch) || ch === "_") {
                this.consume();
                name += ch;
            }

            let type = Token.NAME;
            if (instructions.includes(name))
                type = Token.INSTRUCTION;
            else if (registers.includes(name))
                type = Token.REGISTER;
            else if (keywords.includes(name))
                type = Token.KEYWORD;
            else if (reserved.includes(name))
                type = Token.RESERVED;
            return new Token(type, name, position);
        }

        readNumber() {
            const { position } = this;

            let number = "";

            let ch;
            while (digit.test(ch = this.peekch())) {
                this.consume();
                number += ch;
            }
            while (letter.test(ch = this.peekch()) || digit.test(ch)) {
                this.consume();
                number += ch;
            }

            return new Token(Token.NUMBER, number, position)
        }

        readString() {
            const { position } = this;
            this.consume();

            let string = "";
            let error = null;

            let ch;
            while ((ch = this.peekch()) !== "\"" && ch !== "\n" && ch != null) {
                this.consume();

                if (ch === "\\") {
                    ch = this.peekch();
                    if (ch === "\n" || ch == null)
                        break;
                    this.consume();
                    switch (ch) {
                        case "\\": string += ch; break;
                        case "\"": string += ch; break;
                        case "a": string += "\x07"; break;
                        case "b": string += "\b"; break;
                        case "t": string += "\t"; break;
                        case "n": string += "\n"; break;
                        case "v": string += "\v"; break;
                        case "f": string += "\f"; break;
                        case "r": string += "\r"; break;
                        default:
                            const sequencePosition = [this.position[0], this.position[1] - 2];
                            error ??= new AsmError(sequencePosition, `unexpected escape sequence '\\${ch}'`);
                    }
                } else
                    string += ch;
            }
            if (ch != null)
                this.consume();
            if (ch !== "\"")
                error ??= new AsmError(position, `unterminated string "${escapeStr(string)}"`);

            return new Token(Token.STRING, string, position, error);
        }
    }

    class AsmError {
        constructor(position, message) {
            this.position = position;
            this.message = message;
        }
    }

    class RefExpression {
        values = [];
        operations = [];
        canResolve = false;

        constructor(resolveCallback) {
            this.resolveCallback = resolveCallback;
        }

        tryResolve() {
            if (this.canResolve && this.values.every((value) => value != null))
                this.resolveCallback(this.values.reduce((a, b, index) => {
                    if (a == null)
                        return b;
                    switch (this.operations[index - 1]) {
                        case "+":
                            return a + b;
                        case "-":
                            return a - b;
                    }
                }, null));
        }

        makeResolveCallback() {
            const index = this.values.length;
            this.values.push(null);
            return (value) => {
                this.values[index] = value;
                this.tryResolve();
            };
        }

        set = this.makeResolveCallback();

        add() {
            this.operations.push("+");
            return this.makeResolveCallback();
        }

        sub() {
            this.operations.push("-");
            return this.makeResolveCallback();
        }

        done() {
            this.canResolve = true;
            this.tryResolve();
        }
    }

    class Compiler {
        bytes = [];
        errors = [];
        refs = [];
        names = {};
        statementAddress = 0;
        lineOffsets = []; // [line, byteOffset] of every statement, in order
        instructionSpans = []; // { position, start, end } of every instruction, for the bank check

        constructor(source) {
            this.tokenizer = new Tokenizer(source);
        }

        parseArgs() {
            const args = [];
            let token;
            if ((token = this.tokenizer.lookahead(false)).type !== Token.CHAR || token.value !== "\n")
                if (this.parseArg(args, false)) {
                    let i = 0;
                    while ((token = this.tokenizer.lookahead()).type === Token.CHAR && token.value === ",") {
                        this.tokenizer.next();
                        if (!this.parseArg(args, true))
                            return null;
                        ++i;
                    }
                } else
                    return [];
            return args;
        }

        parseArg(args, required = false) {
            const token = this.tokenizer.lookahead();
            const arg = { position: token.position };
            if (token.type === Token.REGISTER) {
                this.tokenizer.next();
                arg.type = Args.A + registers.indexOf(token.value);
            } else if (token.type === Token.STRING && (token.error || token.value.length !== 1)) {
                this.tokenizer.next();
                arg.type = Args.BYTE;
                if (token.error)
                    this.errors.push(token.error);
                else
                    this.errors.push(new AsmError(token.position, `unexpected string "${escapeStr(token.value)}"`));
            } else if (this.parseExpression((value) => {
                arg.value = value;
                arg.resolveCallback?.(value);
            }, false))
                arg.type = Args.BYTE;
            else {
                if (required)
                    this.errors.push(new AsmError(token.position, `unexpected ${token}`));
                return false;
            }
            args.push(arg);
            return true;
        }

        parseValue(resolveCallback, required = false) {
            let token = this.tokenizer.lookahead();
            if (token.type === Token.NAME || token.type === Token.RESERVED) {
                this.checkReserved(token);
                const value = this.names[token.value];
                if (value != null)
                    resolveCallback(value);
                else
                    this.refs.push({ name: token.value, resolveCallback, position: token.position });
            } else if (token.type === Token.NUMBER)
                resolveCallback(this.parseNumber(token));
            else if (token.type === Token.CHAR && token.value === "$")
                resolveCallback(byteAddress(this.statementAddress));
            else if (token.type === Token.STRING && token.value.length === 1)
                resolveCallback(this.getCharCode(token));
            else {
                if (required)
                    this.errors.push(new AsmError(token.position, `unexpected ${token}`));
                return false;
            }
            this.tokenizer.next();
            return token;
        }

        checkReserved(token) {
            if (token.type === Token.RESERVED)
                this.errors.push(new AsmError(token.position, `'${token.value}' is reserved and cannot be used as a name`));
        }

        parseNumber(token) {
            const value = this.parseNumberValue(token);
            if (value == null)
                this.errors.push(new AsmError(token.position, `invalid number '${token.value}'`));
            return value;
        }

        parseNumberValue(token) {
            if (token.value[0] === "0" && token.value.length > 1)
                if (token.value.length === 2)
                    return parseIntStrict(token.value.slice(1), 8);
                else
                    switch (token.value[1].toLowerCase()) {
                        case "x":
                            return parseIntStrict(token.value.slice(2), 16);
                        case "b":
                            return parseIntStrict(token.value.slice(2), 2);
                    }
            return parseIntStrict(token.value, 10);
        }

        parseExpression(resolveCallback, required = false) {
            const ref = new RefExpression(resolveCallback);

            const firstToken = this.parseValue(ref.set, required);
            if (firstToken) {
                let token;
                let single = true;
                while ((token = this.tokenizer.lookahead()).type === Token.OPERATOR) {
                    this.tokenizer.next();
                    single = false;
                    switch (token.value) {
                        case "+":
                            if (!this.parseValue(ref.add(), required))
                                return false;
                            break;
                        case "-":
                            if (!this.parseValue(ref.sub(), required))
                                return false;
                            break;
                    }
                }

                // A standalone literal must fit in a byte; expression components
                // may exceed it, the result is wrapped modulo 256 instead.
                if (single && firstToken.type === Token.NUMBER) {
                    const value = this.parseNumberValue(firstToken);
                    if (value != null && value > 255)
                        this.errors.push(new AsmError(firstToken.position, `number ${firstToken.value} is out of range 0..255`));
                }

                ref.done();
                return true;
            }
            return false;
        }

        resolveReference(name, value) {
            this.names[name] = value;

            for (let i = 0; i < this.refs.length; ++i) {
                const ref = this.refs[i];
                if (ref.name === name) {
                    ref.resolveCallback(value);
                    this.refs.splice(i--, 1);
                }
            }
        }

        getCharCode(token, index = 0) {
            let charCode = token.value.charCodeAt(index);
            if (charCode < 128)
                return charCode;
            charCode = cp1251map[token.value[index]];
            if (charCode == null) {
                const position = [token.position[0], token.position[1] + index + 1];
                this.errors.push(new AsmError(position, `unexpected character '${token.value[index]}'`));
            }
            return charCode || 0;
        }

        compile() {
            const names = {};

            let token;
            while ((token = this.tokenizer.next()).type !== Token.EOF)
                if (token.type === Token.INSTRUCTION) {
                    const instruction = token.value;
                    const { position } = token;

                    this.statementAddress = this.bytes.length;
                    if (trackLineOffsets)
                        this.lineOffsets.push([position[0], this.statementAddress]);
                    const args = this.parseArgs();
                    if (args == null)
                        continue;

                    let opcode, argTypes;
                    for (const command of commands)
                        if (command.match(instruction, args)) {
                            opcode = command.opcode;
                            argTypes = command.args;
                            break;
                        }

                    if (opcode == null) {
                        this.errors.push(new AsmError(position, "unknown command"));
                        continue;
                    }

                    this.bytes.push(opcode);
                    this.instructionSpans.push({ position, start: this.statementAddress });

                    const argc = args.length;
                    for (let i = 0; i < argc; ++i) {
                        const arg = args[i];
                        if (argTypes[i] === Args.BYTE)
                            if (arg.value)
                                this.bytes.push(arg.value & 0xFF);
                            else {
                                const offset = this.bytes.length;
                                this.bytes.push(0x00);
                                arg.resolveCallback = (value) => this.bytes[offset] = value & 0xFF;
                            }
                    }
                    this.instructionSpans.at(-1).end = this.bytes.length;
                } else if (token.type === Token.CHAR && token.value === ".")
                    this.parseDirective(token, names);
                else if (token.type === Token.NAME || token.type === Token.RESERVED) {
                    this.checkReserved(token);
                    const name = token.value;
                    const { position } = token;

                    this.statementAddress = this.bytes.length;
                    if (trackLineOffsets)
                        this.lineOffsets.push([position[0], this.statementAddress]);
                    token = this.tokenizer.next();

                    if (token.type === Token.KEYWORD && token.value === "db") {
                        this.resolveReference(name, byteAddress(this.bytes.length));
                        do {
                            if ((token = this.tokenizer.lookahead()).type === Token.STRING) {
                                this.tokenizer.next();
                                if (token.error)
                                    this.errors.push(token.error);
                                else
                                    for (let i = 0; i < token.value.length; ++i)
                                        this.bytes.push(this.getCharCode(token, i));
                            } else {
                                const offset = this.bytes.length;
                                this.bytes.push(0x00);
                                this.parseExpression((value) => this.bytes[offset] = value & 0xFF, true);
                            }
                        } while ((token = this.tokenizer.lookahead()).type === Token.CHAR && token.value === "," && this.tokenizer.next())
                    } else if (token.type === Token.KEYWORD && token.value === "equ")
                        this.parseExpression((value) => this.resolveReference(name, value), true);
                    else if (token.type === Token.CHAR && token.value === ":")
                        this.resolveReference(name, byteAddress(this.bytes.length));
                    else {
                        this.errors.push(new AsmError(token.position, `unexpected ${token}`));
                        continue;
                    }

                    if (name in names)
                        this.errors.push(new AsmError(position, `label '${name}' is already defined`));
                    else
                        names[name] = true;
                } else
                    this.errors.push(new AsmError(token.position, `unexpected ${token}`));

            for (const { name, position } of this.refs)
                this.errors.push(new AsmError(position, `unresolved '${name}'`));

            // An instruction running from one bank into the next one has its operand read from
            // another bank, whichever is connected. From the common part into bank 1 at 0x80 it is
            // left alone: code may well run there while bank 1 is connected. Data may run across,
            // it is read by address
            if (banking)
                for (const { position, start, end } of this.instructionSpans)
                    if (start >= bankSize && Math.floor(start / bankSize) !== Math.floor((end - 1) / bankSize))
                        this.errors.push(new AsmError(position, "instruction crosses a bank boundary"));

            if (this.bytes.length > memorySize)
                this.errors.push(new AsmError([0, 0], "memory overflow"));
        }

        // ".bank NAME" pads the code with zeros (nop) up to the start of the next bank, unless it
        // is already there, and gives NAME the number of that bank; in the common part it is bank 1
        parseDirective(dot, names) {
            const directive = this.tokenizer.lookahead();
            if (directive.type !== Token.NAME || directive.value !== "bank"
                || directive.position[0] !== dot.position[0] || directive.position[1] !== dot.position[1] + 1) {
                this.errors.push(new AsmError(dot.position, `unexpected ${dot}`));
                return;
            }
            this.tokenizer.next();

            const token = this.tokenizer.lookahead(false);
            if (token.type !== Token.NAME && token.type !== Token.RESERVED) {
                this.errors.push(new AsmError(token.type === Token.EOF || token.value === "\n" ? dot.position : token.position,
                    "'.bank' expects a bank name"));
                return;
            }
            this.tokenizer.next();
            this.checkReserved(token);
            const name = token.value;

            if (!banking) {
                this.errors.push(new AsmError(dot.position, "'.bank' needs a computer with memory banks"));
                return;
            }

            const start = Math.max(bankSize, Math.ceil(this.bytes.length / bankSize) * bankSize);
            const bank = start / bankSize;
            if (bank > maxBank)
                this.errors.push(new AsmError(token.position, `bank ${bank} is out of range 1..${maxBank}`));
            else
                while (this.bytes.length < start)
                    this.bytes.push(0x00);

            // The directive opens the bank: the editor draws the boundary above it, the padding
            // stays with the statement before
            this.statementAddress = this.bytes.length;
            if (trackLineOffsets)
                this.lineOffsets.push([dot.position[0], this.statementAddress]);

            this.resolveReference(name, bank);
            if (name in names)
                this.errors.push(new AsmError(token.position, `label '${name}' is already defined`));
            else
                names[name] = true;
        }
    }

    Compiler.memorySize = memorySize;
    Compiler.banking = banking;

    return Compiler;
}

const radixPatterns = {
    2: /^[01]+$/,
    8: /^[0-7]+$/,
    10: /^[0-9]+$/,
    16: /^[0-9a-f]+$/i
};

function parseIntStrict(string, radix) {
    return radixPatterns[radix].test(string) ? parseInt(string, radix) : null;
}

function escapeStr(string) {
    return string
        .replace(/\\/g, "\\\\")
        .replace(/\"/g, "\\\"")
        .replace(/\x07/g, "\\a")
        .replace(/\x08/g, "\\b")
        .replace(/\t/g, "\\t")
        .replace(/\n/g, "\\n")
        .replace(/\v/g, "\\v")
        .replace(/\f/g, "\\f")
        .replace(/\r/g, "\\r");
}
