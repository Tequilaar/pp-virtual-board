/** Board deadlines use fixed oscillator ticks. CLKPR divides the CPU and synchronous peripherals. */
export const BOARD_HZ = 20_000_000;
export const BOARD_MHZ = BOARD_HZ / 1e6;
export const cyclesFromNs = (ns: number) => Math.ceil((ns * BOARD_HZ) / 1e9);
export const cyclesFromUs = (us: number) => Math.round((us * BOARD_HZ) / 1e6);
export const cyclesFromMs = (ms: number) => Math.round((ms * BOARD_HZ) / 1e3);
export const cyclesToUs = (cycles: number) => (cycles * 1e6) / BOARD_HZ;
