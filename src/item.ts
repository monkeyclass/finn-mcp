/** Parse a FINN Torget listing page (/recommerce/forsale/item/<id>). */

import * as cheerio from 'cheerio';
import { finnStampToDisplay, formatPrice } from './format.js';
import { FinnError, Http } from './http.js';

export interface Item {
  id: string;
  title: string;
  price: string;
  priceAmount?: number;
  tradeType?: string;
  available: boolean;
  /** FINN's own shipping and safe payment ("Fiks ferdig"), with the shipping line FINN shows, e.g. "Frakt fra 38 kr + Trygg betaling 250 kr". */
  fiksFerdig?: string;
  condition?: string;
  attributes: Record<string, string>;
  description: string;
  location?: string;
  coordinates?: { lat: number; lon: number };
  category: string[];
  lastEdited?: string;
  images: string[];
  url: string;
}

export function parseItemId(idOrUrl: string): string {
  const s = idOrUrl.trim();
  if (/^\d{5,}$/.test(s)) return s;
  // Current URLs (/recommerce/forsale/item/<id>) and the old ones (/bap/forsale/ad.html?finnkode=<id>).
  const m = s.match(/finn\.no\/(?:.*[?&]finnkode=(\d{5,})|(?:.*\/)?item\/(\d{5,})(?:[/?#]|$))/);
  if (m) return (m[1] ?? m[2])!;
  throw new FinnError(`"${idOrUrl}" is not a FINN code or listing URL.`);
}

export function itemPath(id: string): string {
  return `/recommerce/forsale/item/${id}`;
}

export async function getItem(http: Http, idOrUrl: string): Promise<Item> {
  const id = parseItemId(idOrUrl);
  const html = await http.getText(itemPath(id));
  return parseItem(html, id);
}

interface JsonLdProduct {
  '@type'?: string;
  name?: string;
  description?: string;
  itemCondition?: string;
  offers?: { price?: string | number; priceCurrency?: string; availability?: string };
}

export function parseItem(html: string, id: string): Item {
  // The page uses declarative shadow DOM; unwrap <template> so its content is ordinary markup.
  const flat = html.replace(/<template\b[^>]*>/gi, '').replace(/<\/template>/gi, '');
  const $ = cheerio.load(flat);

  let ld: JsonLdProduct | undefined;
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const j = JSON.parse($(el).text()) as JsonLdProduct;
      if (j['@type'] === 'Product') ld = j;
    } catch {
      /* ignore broken JSON-LD */
    }
  });

  const main = $('main').first();
  if (!ld && main.length === 0) throw new FinnError(`Listing ${id} could not be read (page layout changed?).`);

  const h1 = main.find('[data-testid="object-title"], h1').first();
  const title = h1.text().trim() || ld?.name?.trim() || '(no title)';
  const amountRaw = ld?.offers?.price;
  const priceAmount = amountRaw !== undefined && amountRaw !== '' ? Number(amountRaw) : undefined;
  const priceBox = h1.next();
  const priceText = priceBox.find('.h2').first().text().trim();
  const tradeType = priceBox.find('h2').first().text().trim() || undefined;
  const fiksFerdig =
    priceBox.find('[data-testid="ship-it-badge"]').length > 0
      ? priceBox.find('p').filter((_, p) => /frakt|trygg betaling/i.test($(p).text())).first().text().trim() || 'yes'
      : undefined;

  // The attribute chips ("Tilstand: Pent brukt", "Merke: ...") sit in the description section, next to the text.
  const attributes: Record<string, string> = {};
  main.find('section[aria-label="Nøkkelinfo"] p, section[aria-label="Mer informasjon"] p').each((_, p) => {
    const label = $(p).clone().children('b').remove().end().text().replace(/:\s*$/, '').trim();
    const value = $(p).find('b').text().trim();
    if (label && value) attributes[label] = value;
  });

  const descRoot = main.find('[data-testid="description"]').first();
  const descBox = descRoot.find('.whitespace-pre-wrap').first();
  let description = '';
  if (descBox.length) {
    const paras = descBox.find('p');
    description = paras.length
      ? paras
          .map((_, p) => textWithBreaks($, p))
          .get()
          .join('\n')
      : textWithBreaks($, descBox.get(0)!);
  } else {
    description = ld?.description ?? '';
  }

  const location = main.find('[data-testid="object-address"]').first().text().trim() || undefined;
  let coordinates: Item['coordinates'];
  const mapHref = main.find('[data-testid="map-link"]').attr('href');
  if (mapHref) {
    const u = new URL(mapHref, 'https://www.finn.no');
    const lat = Number(u.searchParams.get('lat'));
    const lon = Number(u.searchParams.get('lon'));
    if (Number.isFinite(lat) && Number.isFinite(lon) && lat !== 0) coordinates = { lat, lon };
  }

  const category: string[] = [];
  main.find('w-breadcrumb-item, nav a').each((_, a) => {
    const t = $(a).text().trim();
    if (t && t !== 'Torget' && !category.includes(t)) category.push(t);
  });

  const info = main.find('[data-testid="object-info"]').text().replace(/\s+/g, ' ');
  const edited = info.match(/Sist endret\s*:\s*([^・]+)/);

  const images = extractImages(html, id);
  const availability = ld?.offers?.availability ?? '';

  return {
    id,
    title,
    price: priceAmount !== undefined && Number.isFinite(priceAmount) ? formatPrice(priceAmount) : priceText || 'no price',
    priceAmount: priceAmount !== undefined && Number.isFinite(priceAmount) ? priceAmount : undefined,
    tradeType,
    fiksFerdig,
    available: !/SoldOut|OutOfStock|Discontinued/i.test(availability),
    condition: attributes['Tilstand'],
    attributes,
    description: description.replace(/\n{3,}/g, '\n\n').trim(),
    location,
    coordinates,
    category,
    lastEdited: edited ? finnStampToDisplay(edited[1]!) : undefined,
    images,
    url: `https://www.finn.no${itemPath(id)}`,
  };
}

function textWithBreaks($: cheerio.CheerioAPI, el: Parameters<cheerio.CheerioAPI>[0]): string {
  const c = $(el).clone();
  c.find('br').replaceWith('\n');
  return c.text().replace(/[ \t]+\n/g, '\n').trim();
}

export function extractImages(html: string, id: string): string[] {
  const re = new RegExp(`https://images\\.finncdn\\.no/dynamic/[^/"'\\s]+/item/${id}/([0-9a-f-]{36})`, 'g');
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of html.matchAll(re)) {
    const uuid = m[1]!;
    if (seen.has(uuid)) continue;
    seen.add(uuid);
    out.push(`https://images.finncdn.no/dynamic/1280w/item/${id}/${uuid}`);
  }
  return out;
}

export function renderItem(i: Item): string {
  const lines = [
    `# ${i.title}`,
    `${i.tradeType ?? 'Til salgs'}: ${i.price}${i.available ? '' : ' (no longer available)'}`,
    i.fiksFerdig ? `Fiks ferdig (FINN shipping and safe payment)${i.fiksFerdig === 'yes' ? '' : `: ${i.fiksFerdig}`}` : undefined,
    i.location ? `Location: ${i.location}` : undefined,
    i.category.length ? `Category: ${i.category.join(' > ')}` : undefined,
    ...Object.entries(i.attributes).map(([k, v]) => `${k}: ${v}`),
    i.lastEdited ? `Last edited: ${i.lastEdited}` : undefined,
    `FINN code: ${i.id}`,
    i.url,
    '',
    '## Description (written by the seller)',
    i.description || '(none)',
    '',
    i.images.length ? `## Images (${i.images.length})\n${i.images.join('\n')}` : undefined,
  ];
  return lines.filter((l) => l !== undefined).join('\n');
}
