/* OC1A high for three out of eight clocks, asynchronous to a two-cycle
 * idle loop. The average with a slow low-pass filter is 1.875 V. */
#include <avr/io.h>
#include <avr/power.h>

int main(void) {
  clock_prescale_set(clock_div_32);
  DDRD = _BV(PD5);
  TCCR1A = _BV(COM1A1) | _BV(WGM11);
  TCCR1B = _BV(WGM13) | _BV(WGM12);
  ICR1 = 7;
  OCR1A = 2;
  TCCR1B |= _BV(CS10);
  for (;;) {}
}
