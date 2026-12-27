# LCD nibble probe

`npm test -- tests/lcd.test.ts` builds `build/firmware/lcd_probe.elf` and `build/firmware/lcd_probe.hex` when the AVR toolchain is available. The test compares their flash bytes and runs the HEX against each of the three simulated controller behaviours. It never writes a device.

For a separate physical measurement, use the ATmega1284P at 20 MHz and the exact LCD connections in [probe.c](probe.c). Record the module and controller markings, the firmware revision, and the result of each cold start. Preserve any existing firmware before programming hardware. The test finishes when PD0 lights. Photograph both display lines and repeat after a full power cycle.

| First line | Interpretation of the two test writes |
|---|---|
| `MODE RW-RESET` | Both A and B landed. An R/W transition appears to restart the pair. |
| `MODE HOLD-BUSY` | Only B landed. The lone read while busy appears to have been ignored. |
| `MODE TOGGLE` | Neither landed. Both lone reads appear to have advanced the sequence. |
| `MODE UNEXPECTED`, blank or inconsistent | Inconclusive. Check power, contrast, timing and wiring before repeating. |

Keep the default R/W assumption until physical evidence is available. Simulation alone cannot identify the installed controller.
