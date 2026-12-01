/** Reloj inyectable: el programador y el motor nunca llaman a Date/setTimeout directamente. */
export interface Clock {
  now(): Date;
  /** Espera real (o simulada en tests). Solo para esperas cortas dentro de un envío. */
  sleep(ms: number): Promise<void>;
}

export const systemClock: Clock = {
  now: () => new Date(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** Reloj de tests: el tiempo solo avanza a mano (sleep avanza el reloj y vuelve de inmediato). */
export class FakeClock implements Clock {
  private t: number;

  constructor(start: Date | string) {
    this.t = new Date(start).getTime();
  }

  now(): Date {
    return new Date(this.t);
  }

  set(date: Date | string): void {
    this.t = new Date(date).getTime();
  }

  advance(ms: number): void {
    this.t += ms;
  }

  async sleep(ms: number): Promise<void> {
    this.t += Math.max(0, ms);
  }
}
