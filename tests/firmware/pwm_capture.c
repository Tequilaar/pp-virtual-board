/* PA3 selects ICP3 instead of ICP1. PA2:0 select the clock, PA7 enables ICNC.
 * The test drives a rising, falling and rising edge across a 16-bit wrap. */
#include <avr/io.h>
#include <avr/interrupt.h>

static volatile uint16_t first, high, period;
static volatile uint8_t edges;

static void capture(uint16_t stamp) {
  if (edges == 0) first = stamp;
  else if (edges == 1) high = stamp - first;
  else if (edges == 2) period = stamp - first;
  // A fourth edge can interrupt before main reaches cli(). Keep the
  // first complete measurement, including for short high pulses.
  if (edges < 3) edges++;
}

ISR(TIMER1_CAPT_vect) {
  uint16_t stamp = ICR1;
  TCCR1B ^= _BV(ICES1);
  TIFR1 = _BV(ICF1);
  capture(stamp);
}

ISR(TIMER3_CAPT_vect) {
  uint16_t stamp = ICR3;
  TCCR3B ^= _BV(ICES3);
  TIFR3 = _BV(ICF3);
  capture(stamp);
}

int main(void) {
  uint8_t config = PINA;
  if (config & _BV(PA3)) {
    TCNT3 = 0xff40;
    TCCR3B = (config & 0x87) | _BV(ICES3);
    TIMSK3 = _BV(ICIE3);
  } else {
    TCNT1 = 0xff40;
    TCCR1B = (config & 0x87) | _BV(ICES1);
    TIMSK1 = _BV(ICIE1);
  }
  sei();
  while (edges < 3) {}
  cli();
  GPIOR1 = high;
  GPIOR2 = high >> 8;
  PORTB = period;
  PORTC = period >> 8;
  GPIOR0 = period ? 100UL * high / period : 0;
  for (;;) {}
}
