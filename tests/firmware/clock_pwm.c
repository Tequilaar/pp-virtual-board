/* Same 20 ms period and 1.5 ms OC1A pulse as pwm.c, using CLKPR
 * instead of the Timer1 prescaler. */
#include <avr/io.h>
#include <avr/power.h>

int main(void) {
  clock_prescale_set(clock_div_8);
  DDRD = (1 << PD5);
  ICR1 = 49999;
  OCR1A = 3749;
  TCCR1A = (1 << COM1A1) | (1 << WGM11);
  TCCR1B = (1 << WGM13) | (1 << WGM12) | (1 << CS10);
  for (;;) {}
}
