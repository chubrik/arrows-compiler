import { GameMap } from "../../arrows.js";

const top = new GameMap("AAADAAAAAAAAAhAAABAAAQACAAMABAAFAAYABwAIAAkACgALAAwADQAOAA8AAQAAAAMCDwAAAQACAAMABAAFAAYABwAIAAkACgALAAwADQAOAA8ACgEdAj0DAwAeAwUALQICAAAAAAIDAAABAAIAEgA=");
const bottom = new GameMap("AAAEAAAAAAAFAhwQACAAMABAAFAAYABwAIAAkACgALAAwADQAOAA4QDiAOMA5ADlAOYA5wDoAOkA6gDrAOwA7QDuAO8AARICAhICIgIzA0MBNAM1A0UANwNHADkDSQBaATsDSwA9A00APwNPAAsHMgEUACQDNgI4AjoCPAI+AgQAEwIKECMCRAEWAkYBGAJIARoCSgFbARwCTAFcA10BHgJOAV4DXwEFBSUDJwMpAysDLQMvAwEAAQABGBRYAWgAeAFJAVkBaQB5AYkASgBaAGoAegGKAEsDWwNrAHsBiwBcA2wAfAAKARoAOgABAAAABwotEAJAAVADUQESAkIBUgOCAVMBFAJEAVQDhAHEA0UBVQFGAVYDhgHGA0cBVwFIAVgDiAHIA1kBOgNKAVoDigDKA/oAGwErA2sCiwLLATwDTAGMAl0A3QM+Al4CnwILEjACMgLCAzQCNwM5ACoA2gCrAtsDrAIdAS0DfQJOAX4BzgJfAb8CAgrgAOEA4gDjAOQA5QDmAOcA6ADuAO8ABQwhA5EAIwM1AicDyQNLACwAzAFtAK0AngCuAQErMQNBAKECsQCSAKIBsgAzA0MAkwOjAbMDlAOkAbQDJQOVA6UBtQOWA6YBlwOnASgBOAOYA6gBKQNJAJkDqQFqAJoDqgA7AVsCuwMcAD0AjQC9As0ALgKPAgMBgQGOAxAAJgMEBbYDtwO4A7kDugOdAAIAAAACCwBgAQIM4ADhABIAIgAyAEIAUgCSAKIAsgDCANIA4gAKAXEBcwE=");
const line = new GameMap("AAADAAAAAAAEAgIAABAAIAALAAQACg0iAhQDBQElAAYCBwEIAgkBCgILAQwCDQEOAg8BAQUSAiYCKAIqAiwCLgIFBiQCFQMXAxkDGwMdAx8DAQAAAAUKCwACAQECAgMBBAIFAQcBKAMqAxsDKwIsAwUFEQMTAxcDCAEKARwAAwAJAgsBGgELAgEHIAIiAiQCFQMmABgBGQMMABAAFgMCAAAAAAICAgASACIA");

export const builderConfig = {
    top,
    bottom,
    line,
    rowBytes: 1,  // data bytes on one row of the diskette
    minBytes: 2,  // the smallest payload a diskette can carry (assumed: seen only one sample)
    rowPitch: 3,  // map rows taken by one data row: a header, the bits, a footer
    dataX: 6,     // x of the first data arrow in a row (bit 0; bit 7 stands at x = 20)
    cellPitch: 2, // x step between the cells of one byte
    cells: [      // the arrow for each one-bit value of a cell
        { type: 1, rotation: 3, flipped: false },
        { type: 1, rotation: 2, flipped: false }
    ],
    topX: 0,      // x the top cap is pasted at
    lineX: 0,     // x the row band is pasted at
    lineDy: -1,   // band y relative to its row: the header row above the bits
    bottomDy: -2, // bottom cap y = row count * rowPitch + bottomDy
};
