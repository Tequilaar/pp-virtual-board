/* PB3/OC0A supplies 50% PWM to EN12. Measure the optical period on PD6/ICP1.
 * With eight marks, rpm = 60 * F_CPU / (64 * 8 * period). */
#include <avr/io.h>
#include <avr/interrupt.h>

ISR(TIMER1_CAPT_vect) {
  static uint16_t last;
  uint16_t now = ICR1;
  uint16_t period = now - last;
  last = now;
  GPIOR1 = period;
  GPIOR2 = period >> 8;
  GPIOR0++;
  if (!(GPIOR0 & 15)) PIND = _BV(PD0);
}

int main(void) {
  PORTD = _BV(PD6);
  DDRD = _BV(PD0);
  TCCR1B = _BV(ICNC1) | _BV(CS11) | _BV(CS10);
  TIFR1 = _BV(ICF1);
  TIMSK1 = _BV(ICIE1);
  DDRB = _BV(PB3);
  OCR0A = 127;
  TCCR0A = _BV(COM0A1) | _BV(WGM01) | _BV(WGM00);
  TCCR0B = _BV(CS01) | _BV(CS00);
  sei();
  for (;;) {}
}
