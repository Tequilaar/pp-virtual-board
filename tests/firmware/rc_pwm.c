/* Two 100 kHz low-pass filter inputs. OC1A is high for 50 out of 200
 * oscillator clocks, OC1B for 150. Use the same edges in both UI suites. */
#include <avr/io.h>

int main(void) {
  DDRD = _BV(PD5) | _BV(PD4);
  TCCR1A = _BV(COM1A1) | _BV(COM1B1) | _BV(WGM11);
  TCCR1B = _BV(WGM13) | _BV(WGM12);
  ICR1 = 199;
  OCR1A = 49;
  OCR1B = 149;
  TCCR1B |= _BV(CS10);
  for (;;) {}
}
