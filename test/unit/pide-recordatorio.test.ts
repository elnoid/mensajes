import { describe, expect, it } from 'vitest';
import { asksForReminder } from '../../src/flows/normalize.js';

describe('asksForReminder', () => {
  it.each(['Recuérdame el viernes', '¿me lo recuerdas?', 'me recuerdas mañana porfa', 'puedes recordarme en la tarde?', 'recuérdamelo la próxima semana', 'hazme acordar'])('sí: %s', (t) =>
    expect(asksForReminder(t)).toBe(true),
  );
  it.each(['lo veo más tarde', 'mañana te transfiero', '¿me recuerdas la cuenta?', 'no me recuerdes', 'no recuerdo la cuenta', undefined])('no: %s', (t) =>
    expect(asksForReminder(t)).toBe(false),
  );
});
