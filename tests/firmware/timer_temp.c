/* PA0 selects Timer1 or Timer3. Deliberately interrupt a 16-bit read and
 * a 16-bit write. The Timer0 ISR touches only the selected timer's TCNTL. */
#include <avr/io.h>
#include <avr/interrupt.h>

static volatile uint8_t done;
ISR(TIMER0_COMPA_vect) {
    TCCR0B = 0;
    TIMSK0 = 0;
    if (PINA & 1) (void)TCNT3L;
    else (void)TCNT1L;
    done = 1;
}

static void interrupt_here(void) {
    done = 0;
    TCNT0 = 0;
    OCR0A = 7;
    TIFR0 = _BV(OCF0A);
    TIMSK0 = _BV(OCIE0A);
    TCCR0B = _BV(CS00);
    sei();
    while (!done) {}
    cli();
}

#define PROBE(N) do {                               \
    TCCR##N##B = _BV(WGM##N##3) | _BV(WGM##N##2);  \
    ICR##N = 0x1234;                                \
    TCNT##N = 0x3534;                               \
    (void)ICR##N##L;                                \
    interrupt_here();                               \
    GPIOR0 = ICR##N##H;                             \
    OCR##N##AH = 0x67;                              \
    interrupt_here();                               \
    OCR##N##AL = 0xab;                              \
    GPIOR1 = OCR##N##AH;                            \
    (void)ICR##N##L;                                \
    (void)OCR##N##AL;                               \
    GPIOR2 = ICR##N##H;                             \
} while (0)

int main(void) {
    if (PINA & 1) PROBE(3);
    else PROBE(1);
    for (;;) {}
}
