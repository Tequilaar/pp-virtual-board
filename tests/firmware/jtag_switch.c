/* Configure the GPIO latches first. Only the JTD writes change ownership.
 * Press the active-low PD3 button to give the pins back to JTAG. */
#include <avr/io.h>

int main(void) {
  DDRC = PORTC = _BV(PC2) | _BV(PC3) | _BV(PC4) | _BV(PC5);
  MCUCR = _BV(JTD);
  MCUCR = _BV(JTD);
  while (PIND & _BV(PD3)) {}
  MCUCR = 0;
  MCUCR = 0;
  for (;;) {}
}
