/* OC1A, 10 kHz / 20%. A 220 ohm + 100 nF low-pass feeds PB5 (ICP3).
 * Count rising edges on PA and light PD0 after the first 50. */
#include <avr/io.h>

int main(void) {
  DDRA = 0xff;
  DDRD = _BV(PD5) | _BV(PD0);
  TCCR3B = _BV(ICES3) | _BV(CS30);
  TCCR1A = _BV(COM1A1) | _BV(WGM11);
  TCCR1B = _BV(WGM13) | _BV(WGM12);
  ICR1 = 1999;
  OCR1A = 399;
  TCCR1B |= _BV(CS10);
  for (;;) {
    if (TIFR3 & _BV(ICF3)) {
      TIFR3 = _BV(ICF3);
      if (++PORTA == 50) PORTD |= _BV(PD0);
    }
  }
}
