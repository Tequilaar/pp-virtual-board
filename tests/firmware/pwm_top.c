/* Both timers run Fast PWM with TOP=80, /8. No OC pins are enabled.
 * The three interrupt sources must repeat every 648 CPU clocks. */
#include <avr/io.h>
#include <avr/interrupt.h>

ISR(TIMER1_COMPA_vect) { GPIOR0++; }
ISR(TIMER3_CAPT_vect)  { GPIOR1++; }
ISR(TIMER3_OVF_vect)   { GPIOR2++; }

int main(void) {
  OCR1A = 80;
  TCCR1A = _BV(WGM11) | _BV(WGM10);
  TCCR1B = _BV(WGM13) | _BV(WGM12) | _BV(CS11);
  TIMSK1 = _BV(OCIE1A);
  TCCR3A = _BV(WGM31);
  TCCR3B = _BV(WGM33) | _BV(WGM32);
  ICR3 = 80;
  TCCR3B |= _BV(CS31);
  TIMSK3 = _BV(ICIE3) | _BV(TOIE3);
  sei();
  for (;;) {}
}
