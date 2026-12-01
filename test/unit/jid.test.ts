import { describe, expect, it } from 'vitest';
import { chatJidFor, mergeRefs, normalizePhone, parseJid, sameContact } from '../../src/whatsapp/jid.js';

describe('jid', () => {
  it('distingue LID y teléfono, sin sufijo de dispositivo', () => {
    expect(parseJid('176407342772285@lid')).toEqual({ lid: '176407342772285' });
    expect(parseJid('42593962479825:99@hosted.lid')).toEqual({ lid: '42593962479825' });
    expect(parseJid('56911111111:12@s.whatsapp.net')).toEqual({ phone: '56911111111' });
  });

  it('ignora grupos, estados y JIDs inválidos', () => {
    expect(parseJid('123-456@g.us')).toEqual({});
    expect(parseJid('status@broadcast')).toEqual({});
    expect(parseJid(undefined)).toEqual({});
  });

  it('combina LID y teléfono', () => {
    expect(mergeRefs(parseJid('1@lid'), parseJid('569@s.whatsapp.net'))).toEqual({ lid: '1', phone: '569' });
  });

  it('compara contactos por cualquiera de sus identificadores', () => {
    expect(sameContact({ lid: '1' }, { lid: '1', phone: '2' })).toBe(true);
    expect(sameContact({ phone: '2' }, { lid: '1', phone: '2' })).toBe(true);
    expect(sameContact({ lid: '1' }, { phone: '2' })).toBe(false);
    expect(sameContact({ lid: '1' }, null)).toBe(false);
  });

  it('prefiere LID para enviar', () => {
    expect(chatJidFor({ lid: '1', phone: '2' })).toBe('1@lid');
    expect(chatJidFor({ phone: '2' })).toBe('2@s.whatsapp.net');
  });

  it('normaliza números escritos a mano', () => {
    expect(normalizePhone('+56 9 1234-5678')).toBe('56912345678');
    expect(normalizePhone('abc')).toBeNull();
  });
});
