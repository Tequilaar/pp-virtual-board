/* Two independent clocks and edge polarities. Report captured values on A/C. */
#include <avr/io.h>
#include <avr/interrupt.h>

ISR(TIMER1_CAPT_vect) {
  uint16_t stamp = ICR1;
  PORTA = stamp;
  GPIOR1 = stamp >> 8;
  GPIOR0 |= 1;
}

ISR(TIMER3_CAPT_vect) {
  uint16_t stamp = ICR3;
  PORTC = stamp;
  GPIOR2 = stamp >> 8;
  GPIOR0 |= 2;
}

int main(void) {
  DDRA = DDRC = 0xff;
  TCCR1B = _BV(ICES1) | _BV(CS11);
  TCCR3B = _BV(ICNC3) | _BV(CS31) | _BV(CS30);
  TIMSK1 = _BV(ICIE1);
  TIMSK3 = _BV(ICIE3);
  sei();
  for (;;) {}
}
