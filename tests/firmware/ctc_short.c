/* PA1:0 selects the timer. PA2 selects 48 NOPs or 24 two-clock RJMPs.
 * Read the flags in firmware before unmasking the compare A interrupt.
 * GPIOR1 counts serviced interrupts. Multiple matches can share one flag. */
#include <avr/io.h>
#include <avr/interrupt.h>

#define PROBE(N, MODE_A, MODE_B)                                    \
  ISR(TIMER##N##_COMPA_vect) {                                      \
    if (++GPIOR1 == 3) TIMSK##N = 0;                                \
  }                                                                 \
  static __attribute__((noinline)) void probe##N(uint8_t slow) {    \
    OCR##N##A = 1;                                                  \
    OCR##N##B = 1;                                                  \
    TCCR##N##A = (MODE_A);                                          \
    TCCR##N##B = (MODE_B) | _BV(CS##N##0);                          \
    if (slow) {                                                     \
      TIFR##N = _BV(OCF##N##A) | _BV(OCF##N##B);                    \
      asm volatile(".rept 24\n\trjmp .+0\n\t.endr");                \
    } else {                                                        \
      TIFR##N = _BV(OCF##N##A) | _BV(OCF##N##B);                    \
      asm volatile(".rept 48\n\tnop\n\t.endr");                     \
    }                                                               \
    GPIOR0 = TIFR##N;                                               \
    TIMSK##N = _BV(OCIE##N##A);                                     \
  }

PROBE(0, _BV(WGM01), 0)
PROBE(1, 0, _BV(WGM12))
PROBE(2, _BV(WGM21), 0)
PROBE(3, 0, _BV(WGM32))

int main(void) {
  uint8_t slow = PINA & _BV(PA2);
  switch (PINA & 3) {
    case 0: probe0(slow); break;
    case 1: probe1(slow); break;
    case 2: probe2(slow); break;
    case 3: probe3(slow); break;
  }
  sei();
  for (;;) {}
}
