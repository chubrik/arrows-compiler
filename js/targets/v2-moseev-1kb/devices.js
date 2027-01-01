import { bankPort } from "../v2-chubrik-1kb/devices.js";

// The ports as Moseev lists them. The digital indicator, the terminal and the bank port work as
// their counterparts 3A to 3D and 3F of the Chubrik v2 computer with the 1 KB memory, only at
// other addresses; the display is his own, and so are the bits that connect the devices
export const portDocs = {
    0x78: { doc: "**Port 78** — the display, right half: the byte written appears in the bottom row and pushes the rows above it up" },
    0x79: { doc: "**Port 79** — the display, left half: the byte written appears in the bottom row and pushes the rows above it up" },
    0x7A: { doc: "**Port 7A** — the digital indicator: the byte written appears as a decimal number" },
    0x7B: { doc: "**Port 7B** — the digital indicator: the byte written, multiplied by 256, appears as a decimal number" },
    0x7C: { doc: "**Port 7C** — the terminal: the byte written appears as a character in the `cp1251` encoding" },
    0x7D: { doc: "**Port 7D** — the terminal: every six bytes written appear as one graphic character" },
    0x7E: {
        doc: "**Port 7E** — the input on read, the output devices on write:\n"
            + "- bit 6 — display\n"
            + "- bits 3,2 — digital indicator: `01` unsigned, `11` signed\n"
            + "- bit 0 — terminal"
    },
    0x7F: bankPort(3, 0x7F) // the common part and 7 banks of 128 bytes: 1 KB
};
