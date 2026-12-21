import { describe, expect, it } from 'vitest';
import { adRows, losingAds, salesByAd } from '../../src/ads/attribution.js';
import { migrate, openDatabase } from '../../src/db/database.js';
import { firstAdReferralAt, insertAdReferral } from '../../src/db/repos/ad-referrals.js';
import { createConnection } from '../../src/db/repos/connections.js';
import { upsertContact } from '../../src/db/repos/contacts.js';
import { insertPayment } from '../../src/db/repos/payments.js';
import { adReferralFrom } from '../../src/whatsapp/baileys/baileys-adapter.js';

const DAY = 86_400_000;
const NOW = new Date('2026-12-16T18:00:00Z');
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);

describe('anuncio de origen en el mensaje de WhatsApp', () => {
  it('lee externalAdReply del contenido (texto o imagen)', () => {
    const ext = { sourceType: 'ad', sourceId: '120210000001', title: 'Clases de costura', sourceUrl: 'https://fb.me/x', ctwaClid: 'abc' };
    expect(adReferralFrom({ extendedTextMessage: { text: 'Hola', contextInfo: { externalAdReply: ext } } }, 'extendedTextMessage')).toEqual({
      id: '120210000001',
      title: 'Clases de costura',
      url: 'https://fb.me/x',
      clid: 'abc',
    });
    expect(adReferralFrom({ imageMessage: { contextInfo: { externalAdReply: { sourceId: '9' } } } }, 'imageMessage')).toEqual({ id: '9' });
    expect(adReferralFrom({ conversation: 'hola' }, 'conversation')).toBeNull();
    expect(adReferralFrom({ extendedTextMessage: { contextInfo: { externalAdReply: { sourceType: 'post', sourceId: '1' } } } }, 'extendedTextMessage')).toBeNull();
    expect(adReferralFrom({ extendedTextMessage: { contextInfo: { externalAdReply: { title: 'sin id' } } } }, 'extendedTextMessage')).toBeNull();
  });
});

describe('ventas por anuncio', () => {
  function world() {
    const db = openDatabase(':memory:');
    migrate(db);
    createConnection(db, 'ventas', 'Ventas');
    let n = 0;
    const clienta = () => upsertContact(db, 'ventas', { phone: `5691000${String(++n).padStart(4, '0')}` });
    const ref = (contactId: number, adId: string, at: Date, title = `Anuncio ${adId}`) =>
      insertAdReferral(db, { connectionId: 'ventas', contactId, waMessageId: `w${++n}`, ad: { id: adId, title }, at });
    const pay = (contactId: number, amount: number, at: Date) =>
      insertPayment(db, { connectionId: 'ventas', contactId, flowRunId: null, waMessageId: `p${++n}`, amount, status: 'valid', at });
    return { db, clienta, ref, pay };
  }

  it('una venta es del último anuncio de la clienta en los 28 días antes de pagar', () => {
    const { db, clienta, ref, pay } = world();
    const ana = clienta();
    ref(ana.id, 'A', ago(5));
    ref(ana.id, 'B', ago(3)); // el último antes de pagar
    pay(ana.id, 10000, ago(2));
    const bea = clienta();
    ref(bea.id, 'A', ago(40)); // más de 28 días antes de pagar
    pay(bea.id, 7000, ago(1));
    const cata = clienta();
    pay(cata.id, 5000, ago(1)); // nunca escribió desde un anuncio
    ref(cata.id, 'A', ago(0.5)); // escribió desde un anuncio después de pagar: llega, no vende

    const s = salesByAd(db, ['ventas'], ago(7), NOW);
    expect(s.get('A')).toMatchObject({ arrived: 2, paid: 0, amount: 0, title: 'Anuncio A' });
    expect(s.get('B')).toMatchObject({ arrived: 1, paid: 1, amount: 10000 });
    expect(s.get(null)).toMatchObject({ paid: 2, amount: 12000 });
    expect(firstAdReferralAt(db, ['ventas'])?.toISOString()).toBe(ago(40).toISOString());
  });

  it('junta con el gasto, ordena por gasto y marca los que pierden', () => {
    const { db, clienta, ref, pay } = world();
    const ana = clienta();
    ref(ana.id, 'A', ago(2), 'Video');
    pay(ana.id, 30000, ago(1));
    const sales = salesByAd(db, ['ventas'], ago(7), NOW);
    const spend = new Map([
      ['A', { adId: 'A', adName: 'Video tutorial', campaignName: 'Invierno', spend: 10000 }],
      ['C', { adId: 'C', adName: 'Carrusel', campaignName: 'Invierno', spend: 25000 }],
      ['D', { adId: 'D', adName: 'Chico', campaignName: null, spend: 2000 }],
    ]);
    const rows = adRows(sales, spend);
    expect(rows.map((r) => [r.name, r.spend, r.amount, r.roas])).toEqual([
      ['Carrusel', 25000, 0, 0],
      ['Video tutorial', 10000, 30000, 3],
      ['Chico', 2000, 0, 0],
    ]);
    expect(losingAds(rows).map((r) => r.name)).toEqual(['Carrusel']); // «Chico» gastó menos del mínimo
    // Sin Meta Ads: solo ventas, sin gasto ni ROAS
    expect(adRows(sales, null)).toEqual([
      { adId: 'A', name: 'Video', campaign: null, spend: null, arrived: 1, paid: 1, amount: 30000, roas: null },
    ]);
  });
});
