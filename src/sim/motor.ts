import { BOARD_HZ } from '../clock';
import { VCC } from '../circuit/circuit';

/** Uncalibrated no-load teaching model. Integrate both velocity and displacement
 * across each constant drive interval, including PWM edges inside a CPU chunk. */
export class Motor {
  rpm = 0;
  turns = 0;
  volts = 0;
  braking = false;

  constructor(private at: number) {}

  advance(now: number) {
    const dt = (now - this.at) / BOARD_HZ;
    if (dt <= 0) return;
    this.at = now;
    const target = 3000 * Math.max(-1, Math.min(1, this.volts / VCC));
    const tau = this.braking ? 0.025 : 0.1;
    const delta = (this.rpm - target) * Math.expm1(-dt / tau);
    this.turns += (target * dt - delta * tau) / 60;
    this.rpm += delta;
    if (!target && Math.abs(this.rpm) < 0.001) this.rpm = 0;
  }

  illuminated(slots: number) {
    return (Math.floor(this.turns * slots * 2) & 1) === 1;
  }
}

export interface GateReading {
  motor: string;
  slots: number;
  powered: boolean;
  illuminated: boolean;
  /** Dark-to-light transitions of the wheel, independent of the OUT circuit. */
  marks: number;
  /** Last confirmed OUT level. Both false until a threshold is reached. */
  low: boolean;
  high: boolean;
  /** Confirmed falling edges on OUT. Firmware counts its own captures. */
  pulses: number;
}
