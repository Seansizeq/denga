import { describe, expect, it } from 'vitest';
import {
  extractCurrency,
  extractDate,
  extractItems,
  extractShop,
  extractTotal,
  parseReceipt,
  pickCategoryId,
} from './receipts.js';

describe('receipts parser', () => {
  describe('extractTotal', () => {
    it('finds total after Ukrainian keyword', () => {
      const text = `АТБ-Маркет\nХліб 22.50\nМолоко 38.90\nСУМА 61.40 грн`;
      expect(extractTotal(text)).toBeCloseTo(61.4, 2);
    });

    it('handles RAZEM (Polish) on the same line', () => {
      const text = `Biedronka\nMleko 4,99\nChleb 5,50\nRAZEM PLN 10,49`;
      expect(extractTotal(text)).toBeCloseTo(10.49, 2);
    });

    it('handles "ДО СПЛАТИ" with number on the next line', () => {
      const text = `Сільпо\nЯйця 45.00\nДО СПЛАТИ\n245,67 грн`;
      expect(extractTotal(text)).toBeCloseTo(245.67, 2);
    });

    it('falls back to largest number in tail when no keyword', () => {
      const text = `Shop\nA 1.00\nB 2.00\nC 99.99`;
      expect(extractTotal(text)).toBeCloseTo(99.99, 2);
    });

    it('parses thousands separator with space', () => {
      const text = `Магазин\nТовар 1 234,56\nИТОГО 1 234,56 грн`;
      expect(extractTotal(text)).toBeCloseTo(1234.56, 2);
    });

    it('returns null on empty input', () => {
      expect(extractTotal('')).toBeNull();
      expect(extractTotal(null)).toBeNull();
    });

    it('prefers SUMA PLN over PTU/VAT subtotal lines', () => {
      const text = [
        'CARREFOUR POLSKA',
        'Kwota PTU A 23,00% 2,94',
        'Kwota PTU C 05,00% 1,39',
        'SUMA PTU 4,33',
        'SUMA PLN 44,99',
      ].join('\n');
      expect(extractTotal(text)).toBeCloseTo(44.99, 2);
    });

    it('does not treat time parts like 14:49 as total', () => {
      const text = [
        'X-KOM',
        '02-01-2026 14:49',
        'Suma: PLN 1 159,00',
      ].join('\n');
      expect(extractTotal(text)).toBeCloseTo(1159, 2);
    });

    it('parses integer totals without decimal separator', () => {
      const text = [
        'ATB',
        'Хліб 22',
        'Молоко 39',
        'СУМА 61',
      ].join('\n');
      expect(extractTotal(text)).toBeCloseTo(61, 2);
    });
  });

  describe('extractCurrency', () => {
    it('detects PLN', () => {
      expect(extractCurrency('Razem 10 PLN')).toBe('PLN');
      expect(extractCurrency('25 zł')).toBe('PLN');
    });

    it('detects UAH', () => {
      expect(extractCurrency('100 грн')).toBe('UAH');
      expect(extractCurrency('150 ₴')).toBe('UAH');
    });

    it('detects USD', () => {
      expect(extractCurrency('Total $42.00')).toBe('USD');
    });

    it('defaults to UAH', () => {
      expect(extractCurrency('No currency markers here')).toBe('UAH');
    });
  });

  describe('extractDate', () => {
    it('parses DD.MM.YYYY', () => {
      expect(extractDate('Дата: 15.03.2026')).toBe('2026-03-15');
    });

    it('parses YYYY-MM-DD', () => {
      expect(extractDate('Date 2026-04-30 14:22')).toBe('2026-04-30');
    });

    it('returns null when missing', () => {
      expect(extractDate('no date')).toBeNull();
    });

    it('returns null for impossible calendar dates', () => {
      expect(extractDate('Date 2026-01-62')).toBeNull();
      expect(extractDate('Дата 31.02.2026')).toBeNull();
    });
  });

  describe('extractShop', () => {
    it('finds known chain in header', () => {
      const text = `АТБ-Маркет\nм. Київ\n01.01.2026\nХліб 20.00`;
      expect(extractShop(text)).toMatch(/АТБ/i);
    });

    it('finds Polish chain', () => {
      expect(extractShop('Biedronka sp. z o.o.\nul. Marszałkowska 1')).toMatch(/Biedronka/i);
    });

    it('falls back to first sensible line', () => {
      const text = `Магазин на розi\nХліб 22.00\nСУМА 22.00`;
      expect(extractShop(text)).toMatch(/Магазин/);
    });

    it('does not treat address lines as shop name', () => {
      const text = [
        '03-734 Warszawa ul. Targowa 72',
        'PARAGON FISKALNY',
        'CHIPSY 13,89',
        'SUMA PLN 13,89',
      ].join('\n');
      expect(extractShop(text)).toBeNull();
    });

    it('does not treat generic category words as shop name', () => {
      const text = [
        'CAFE',
        'KAWA LATTE 14,99',
        'SUMA PLN 14,99',
      ].join('\n');
      expect(extractShop(text)).toBeNull();
    });
  });

  describe('extractItems', () => {
    it('parses simple item lines', () => {
      const text = `АТБ\nХліб білий 22.50\nМолоко 1л 38.90\nСУМА 61.40`;
      const items = extractItems(text);
      expect(items).toHaveLength(2);
      expect(items[0]).toEqual({ name: 'Хліб білий', amount: 22.5 });
      expect(items[1]).toEqual({ name: 'Молоко 1л', amount: 38.9 });
    });

    it('skips total/keyword lines', () => {
      const text = `Сільпо\nКаша 12.00\nИТОГО 12.00`;
      const items = extractItems(text);
      expect(items.map((i) => i.name)).toEqual(['Каша']);
    });

    it('returns empty when no item-like lines', () => {
      expect(extractItems('Just text')).toEqual([]);
    });

    it('skips address and tax metadata lines in Polish receipts', () => {
      const text = [
        '03-734 Warszawa ul. Targowa 72',
        'Nr res. BDO: 000009699',
        'NIP 9370008168',
        'Kwota PTU 23,00% 2,94',
        'CHIPSY 13,89',
      ].join('\n');
      const items = extractItems(text);
      expect(items).toEqual([{ name: 'CHIPSY', amount: 13.89 }]);
    });

    it('skips OCR-garbage service lines like SP.OP and PLN 1', () => {
      const text = [
        'SP.OP.A: 1 159,00 PTU 23%',
        'PLN 1 159,00',
        'SLUCHAWKI TRUE # APPLE AIRPODS 159,00',
      ].join('\n');
      const items = extractItems(text);
      expect(items).toEqual([{ name: 'SLUCHAWKI TRUE # APPLE AIRPODS', amount: 159 }]);
    });

    it('skips payment lines like BLIK from items', () => {
      const text = [
        'SKLEP XYZ',
        'BUŁKA 2,50',
        'SER 5,00',
        'BLIK 7,50',
      ].join('\n');
      const items = extractItems(text);
      expect(items).toEqual([
        { name: 'BUŁKA', amount: 2.5 },
        { name: 'SER', amount: 5 },
      ]);
    });

    it('parses grouped-thousands item amounts', () => {
      const text = [
        'X-KOM',
        'SLUCHAWKI TRUE APPLE AIRPODS 1 159,00',
        'Suma: PLN 1 159,00',
      ].join('\n');
      const items = extractItems(text);
      expect(items).toEqual([{ name: 'SLUCHAWKI TRUE APPLE AIRPODS', amount: 1159 }]);
    });
  });

  describe('pickCategoryId', () => {
    it('maps grocery chain to food', () => {
      expect(pickCategoryId('ATB Market', [])).toBe('food');
      expect(pickCategoryId('Biedronka', [])).toBe('food');
      expect(pickCategoryId('DINO', [])).toBe('food');
    });

    it('maps fuel station to transport', () => {
      expect(pickCategoryId('OKKO АЗС', [])).toBe('transport');
      expect(pickCategoryId('WOG', [])).toBe('transport');
    });

    it('maps pharmacy to health', () => {
      expect(pickCategoryId('Аптека Доброго дня', [])).toBe('health');
      expect(pickCategoryId('HEBE', [])).toBe('health');
    });

    it('uses item keywords when shop is unknown', () => {
      const items = [
        { name: 'Хліб', amount: 20 },
        { name: 'Молоко', amount: 30 },
      ];
      expect(pickCategoryId('Random shop name', items)).toBe('food');
    });

    it('matches Polish item keywords with diacritics', () => {
      const items = [
        { name: 'SER GOUDA', amount: 7.99 },
        { name: 'BUŁKA', amount: 1.29 },
        { name: 'MASŁO', amount: 8.99 },
      ];
      expect(pickCategoryId('Unknown', items)).toBe('food');
    });

    it('falls back to other_expense', () => {
      expect(pickCategoryId('Unknown', [{ name: 'Mystery item', amount: 5 }])).toBe('other_expense');
    });

    // Та сама кава з банку лягає в «Продукти» або власне «Кафе» — чек мусить
    // сказати те саме, а не «Розваги».
    it('puts cafes where a bank purchase there would go', () => {
      expect(pickCategoryId('McDonalds', [])).toBe('food');
      expect(pickCategoryId('Bistro', [{ name: 'Капучино', amount: 60 }])).toBe('food');
      const own = [
        { id: 'food', name: 'Продукти', type: 'expense' },
        { id: 'custom:%D0%9A%D0%B0%D0%B2%D0%B0|Coffee|%23000', name: 'Кава', type: 'expense' },
        { id: 'other_expense', name: 'Інше', type: 'expense' },
      ];
      expect(pickCategoryId('McDonalds', [], { categories: own })).toBe(own[1].id);
      expect(pickCategoryId('Bistro', [{ name: 'Капучино', amount: 60 }], { categories: own })).toBe(own[1].id);
    });

    it('obeys the rule the person taught for this shop', () => {
      const categories = [
        { id: 'food', name: 'Продукти', type: 'expense' },
        { id: 'home', name: 'Житло', type: 'expense' },
        { id: 'other_expense', name: 'Інше', type: 'expense' },
      ];
      expect(pickCategoryId('Biedronka', [], { categories, rules: { biedronka: 'home' } })).toBe('home');
    });

    it('never returns a category the person does not have', () => {
      const categories = [
        { id: 'transport', name: 'Транспорт', type: 'expense' },
        { id: 'other_expense', name: 'Інше', type: 'expense' },
      ];
      expect(pickCategoryId('ATB Market', [{ name: 'Хліб', amount: 20 }], { categories })).toBe('other_expense');
    });
  });

  describe('parseReceipt', () => {
    it('parses a complete ATB-style receipt', () => {
      const text = [
        'АТБ-Маркет',
        'м. Київ, вул. Шевченка 1',
        '15.03.2026 14:23',
        '',
        'Хліб білий 22.50',
        'Молоко 1л 38.90',
        '',
        'СУМА 61.40 грн',
      ].join('\n');
      const r = parseReceipt(text);
      expect(r.shop).toMatch(/АТБ/i);
      expect(r.total).toBeCloseTo(61.4, 2);
      expect(r.currency).toBe('UAH');
      expect(r.date).toBe('2026-03-15');
      expect(r.categoryId).toBe('food');
      expect(r.items.length).toBeGreaterThanOrEqual(2);
    });

    it('parses an OKKO fuel receipt', () => {
      const text = [
        'OKKO',
        'АЗС № 123',
        '20.04.2026 09:10',
        'A95 Євро 25,5л 1 234,56',
        'СУМА 1 234,56 грн',
      ].join('\n');
      const r = parseReceipt(text);
      expect(r.shop).toMatch(/OKKO/i);
      expect(r.total).toBeCloseTo(1234.56, 2);
      expect(r.categoryId).toBe('transport');
    });

    it('parses a Biedronka receipt with PLN', () => {
      const text = [
        'Biedronka sp. z o.o.',
        'ul. Marszałkowska 1',
        '30.04.2026',
        'Mleko 4,99',
        'Chleb razowy 5,50',
        'RAZEM PLN 10,49',
      ].join('\n');
      const r = parseReceipt(text);
      expect(r.shop).toMatch(/Biedronka/i);
      expect(r.total).toBeCloseTo(10.49, 2);
      expect(r.currency).toBe('PLN');
      expect(r.categoryId).toBe('food');
    });

    it('parses a DINO grocery receipt as food', () => {
      const text = [
        'DINO',
        '10.05.2026',
        'MASŁO EXTRA 8,99',
        'WODA MIN. 3,49',
        'RAZEM PLN 12,48',
      ].join('\n');
      const r = parseReceipt(text);
      expect(r.shop).toMatch(/DINO/i);
      expect(r.total).toBeCloseTo(12.48, 2);
      expect(r.currency).toBe('PLN');
      expect(r.categoryId).toBe('food');
    });

    it('parses a HEBE receipt as health', () => {
      const text = [
        'HEBE',
        '10.05.2026',
        'SZAMPON 14,99',
        'KREM 19,99',
        'RAZEM PLN 34,98',
      ].join('\n');
      const r = parseReceipt(text);
      expect(r.shop).toMatch(/HEBE/i);
      expect(r.total).toBeCloseTo(34.98, 2);
      expect(r.currency).toBe('PLN');
      expect(r.categoryId).toBe('health');
    });

    it('returns safe defaults on garbage input', () => {
      const r = parseReceipt('');
      expect(r.shop).toBeNull();
      expect(r.total).toBeNull();
      expect(r.currency).toBe('UAH');
      expect(r.date).toBeNull();
      expect(r.categoryId).toBe('other_expense');
      expect(r.items).toEqual([]);
    });

    it('parses Carrefour-like Polish receipt and ignores header/address rows', () => {
      const text = [
        'CARREFOUR POLSKA SP Z O.O.',
        '03-734 Warszawa ul. Targowa 72',
        'Nr res. BDO: 000009699',
        'NIP 9370008168',
        'PARAGON FISKALNY',
        'C_CHIPSY LYUKS 125G *13,89= 13,89 C',
        'A_CZEKOLADA MILKA 8 *8,49= 8,49 A',
        'A_NAPOJ MOGU MOGU 0 *4,99= 4,99 A',
        'SUMA PTU 4,33',
        'SUMA PLN 44,99',
        'Płatność Gotówka 50,00',
      ].join('\n');
      const r = parseReceipt(text);
      expect(r.shop).toMatch(/CARREFOUR/i);
      expect(r.currency).toBe('PLN');
      expect(r.total).toBeCloseTo(44.99, 2);
      expect(r.items.some((x) => /Warszawa|NIP|BDO/i.test(x.name))).toBe(false);
      expect(r.items.some((x) => /CHIPSY/i.test(x.name))).toBe(true);
    });

    it('does not confuse time with total on X-KOM-like receipt', () => {
      const text = [
        'X-KOM',
        '02-01-2026 14:49',
        'PARAGON FISKALNY',
        'SLUCHAWKI TRUE W APPLE AIRPODS PRO 3 A A 1*1 159,00 1 159,00 A',
        'Suma PTU: 216,72',
        'Suma: PLN 1 159,00',
        'Gotówka: 1 159,00',
      ].join('\n');
      const r = parseReceipt(text);
      expect(r.shop).toMatch(/X-KOM/i);
      expect(r.currency).toBe('PLN');
      expect(r.total).toBeCloseTo(1159, 2);
      expect(r.total).not.toBeCloseTo(49, 2);
    });

    it('prefers payment amount when OCR inflates total line', () => {
      const text = [
        'X-KOM',
        'PARAGON FISKALNY',
        'SLUCHAWKI TRUE W APPLE AIRPODS PRO 3 A A 1*1 159,60',
        'Suma: 3 159,60',
        'Gotówka: 1 159,00',
        '02-01-2026 14:49',
      ].join('\n');
      const r = parseReceipt(text);
      expect(r.total).toBeCloseTo(1159, 2);
      expect(r.total).not.toBeCloseTo(3159.6, 2);
      expect(r.date).toBe('2026-01-02');
    });

    it('does not replace total with tendered cash amount when change is present', () => {
      const text = [
        'CARREFOUR',
        'CHIPSY 13,89',
        'SUMA PLN 44,99',
        'GOTÓWKA 100,00',
        'RESZTA 55,01',
      ].join('\n');
      const r = parseReceipt(text);
      expect(r.total).toBeCloseTo(44.99, 2);
    });

    it('does not include payment rows in parsed items', () => {
      const text = [
        'SKLEP XYZ',
        'BUŁKA 2,50',
        'SER 5,00',
        'BLIK 7,50',
      ].join('\n');
      const r = parseReceipt(text);
      expect(r.total).toBeCloseTo(7.5, 2);
      expect(r.items).toEqual([
        { name: 'BUŁKA', amount: 2.5 },
        { name: 'SER', amount: 5 },
      ]);
    });
  });
});
