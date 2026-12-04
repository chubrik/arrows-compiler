import { bankPort } from "../v2-chubrik-1kb/devices.js";

// The terminal ports work as the addresses 3C and 3D of the Chubrik v2 computer, and the bank
// port as on that computer with the 1 KB memory, only at other addresses
export const portDocs = {
    0x7A: { doc: "**Port 7A** — the terminal: the byte written appears as a character in the `cp1251` encoding" },
    0x7B: { doc: "**Port 7B** — the terminal: every six bytes written appear as one graphic character" },
    0x7C: { doc: "**Port 7C** — the display, left half: the byte written appears in the bottom row and pushes the rows above it up" },
    0x7D: { doc: "**Port 7D** — the display, right half: the byte written appears in the bottom row and pushes the rows above it up" },
    0x7E: { doc: "**Port 7E** — the input port" },
    0x7F: bankPort(3, 0x7F) // the common part and 7 banks of 128 bytes: 1 KB
};
