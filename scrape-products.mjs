#!/usr/bin/env node

import { writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';

function usage() {
  return `Usage:
  npm run scrape -- <listing-page-url> [options]

Options:
  --url <url>             Listing/category page URL (alternative to positional URL)
  --item <selector>       CSS selector for each product card
  --name <selector>       Product name selector, relative to each card
  --brand <selector>      Product brand selector, relative to each card
  --brand-value <text>    Use the same brand for every product on the page
  --link <selector>       Product link selector, relative to each card
  --image <selector>      Product image selector, relative to each card
  --wait-for <selector>   Wait for this selector before extracting
  --scroll-count <number> Scroll passes for lazy/infinite content (default: 4)
  --timeout <ms>          Navigation/selector timeout (default: 30000)
  --output <path>         Write JSON to a file instead of stdout
  --headed                Show the browser window
  --help                  Show this help

Example:
  npm run scrape -- https://scrapingsandbox.com/ --output products.json
`;
}

function readArgs(argv) {
  const options = {
    url: undefined,
    item: undefined,
    name: undefined,
    brand: undefined,
    brandValue: undefined,
    link: undefined,
    image: undefined,
    waitFor: undefined,
    output: undefined,
    scrollCount: 4,
    timeout: 30_000,
    headed: false,
    help: false,
  };

  const valueOptions = new Map([
    ['--url', 'url'],
    ['--item', 'item'],
    ['--name', 'name'],
    ['--brand', 'brand'],
    ['--brand-value', 'brandValue'],
    ['--link', 'link'],
    ['--image', 'image'],
    ['--wait-for', 'waitFor'],
    ['--output', 'output'],
    ['--scroll-count', 'scrollCount'],
    ['--timeout', 'timeout'],
  ]);

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--headed') {
      options.headed = true;
    } else if (argument === '--help' || argument === '-h') {
      options.help = true;
    } else if (valueOptions.has(argument)) {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) {
        throw new Error(`${argument} requires a value`);
      }
      options[valueOptions.get(argument)] = value;
      index += 1;
    } else if (!argument.startsWith('-') && !options.url) {
      options.url = argument;
    } else {
      throw new Error(`Unknown argument: ${argument}`);
    }
  }

  options.scrollCount = Number.parseInt(options.scrollCount, 10);
  options.timeout = Number.parseInt(options.timeout, 10);
  if (!Number.isInteger(options.scrollCount) || options.scrollCount < 0) {
    throw new Error('--scroll-count must be a non-negative integer');
  }
  if (!Number.isInteger(options.timeout) || options.timeout <= 0) {
    throw new Error('--timeout must be a positive integer');
  }

  return options;
}

function validateUrl(value) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`Invalid URL: ${value}`);
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Only http:// and https:// URLs are supported');
  }
  return parsed.href;
}

async function scrollPage(page, count) {
  let previousHeight = 0;
  let unchangedPasses = 0;

  for (let pass = 0; pass < count; pass += 1) {
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(700);

    if (height === previousHeight) unchangedPasses += 1;
    else unchangedPasses = 0;
    previousHeight = height;
    if (unchangedPasses >= 2) break;
  }

  await page.evaluate(() => window.scrollTo(0, 0));
}

async function extractProducts(page, selectors) {
  return page.evaluate((custom) => {
    const clean = (value) => value?.replace(/\s+/g, ' ').trim() || null;
    const absoluteUrl = (value) => {
      if (!value) return null;
      try {
        return new URL(value, document.baseURI).href;
      } catch {
        return null;
      }
    };
    const imageUrl = (image) => {
      if (!image) return null;
      const srcset = image.getAttribute('data-srcset') || image.getAttribute('srcset');
      const largestSrcsetCandidate = srcset
        ?.split(',')
        .map((part) => part.trim().split(/\s+/)[0])
        .filter(Boolean)
        .at(-1);
      return absoluteUrl(
        image.currentSrc ||
          image.getAttribute('data-src') ||
          image.getAttribute('data-lazy-src') ||
          largestSrcsetCandidate ||
          image.getAttribute('src'),
      );
    };
    const first = (root, selector) => {
      try {
        return selector ? root.querySelector(selector) : null;
      } catch {
        return null;
      }
    };

    const fromJsonLd = [];
    const visitJsonLd = (value) => {
      if (!value || typeof value !== 'object') return;
      if (Array.isArray(value)) {
        value.forEach(visitJsonLd);
        return;
      }
      const type = value['@type'];
      const types = Array.isArray(type) ? type : [type];
      if (types.includes('Product')) {
        const offerUrl = Array.isArray(value.offers)
          ? value.offers.find((offer) => offer?.url)?.url
          : value.offers?.url;
        const image = Array.isArray(value.image) ? value.image[0] : value.image;
        const brand = Array.isArray(value.brand) ? value.brand[0] : value.brand;
        fromJsonLd.push({
          name: clean(value.name),
          brand: clean(typeof brand === 'object' ? brand?.name : brand) || clean(custom.brandValue),
          url: absoluteUrl(value.url || offerUrl),
          imageUrl: absoluteUrl(typeof image === 'object' ? image?.url : image),
        });
      }
      if (value.item) visitJsonLd(value.item);
      if (value.itemListElement) visitJsonLd(value.itemListElement);
      if (value['@graph']) visitJsonLd(value['@graph']);
    };

    document.querySelectorAll('script[type="application/ld+json"]').forEach((script) => {
      try {
        visitJsonLd(JSON.parse(script.textContent));
      } catch {
        // Malformed third-party JSON-LD should not abort DOM extraction.
      }
    });

    let cards = [];
    if (custom.item) {
      cards = [...document.querySelectorAll(custom.item)];
    } else {
      const likelyCards = [
        '[itemtype*="schema.org/Product"]',
        '[data-testid*="product"]',
        '[class*="product-card"]',
        '[class*="productCard"]',
        'article',
      ];
      for (const selector of likelyCards) {
        const matches = [...document.querySelectorAll(selector)].filter(
          (node) => node.querySelector('a[href]') && node.querySelector('img'),
        );
        if (matches.length >= 2) {
          cards = matches;
          break;
        }
      }
      if (cards.length === 0) {
        const productLinkSelectors = [
          'main a[href*="/product/"]:has(img)',
          'main a[href*="/products/"]:has(img)',
          'main a[href*="/p/"]:has(img)',
          'main a[href*="/dp/"]:has(img)',
        ];
        const productLinks = [
          ...document.querySelectorAll(productLinkSelectors.join(',')),
        ];
        if (productLinks.length >= 2) cards = productLinks;
      }
      if (cards.length === 0) {
        cards = [...document.querySelectorAll('main a[href]:has(img), a[href]:has(img)')];
      }
    }

    const domProducts = cards.map((card) => {
      const image =
        first(card, custom.image) ||
        (card.matches?.('img') ? card : null) ||
        card.querySelector('img');
      const link =
        first(card, custom.link) ||
        (card.matches?.('a[href]') ? card : null) ||
        image?.closest('a[href]') ||
        card.querySelector('a[href]');
      const nameNode =
        first(card, custom.name) ||
        card.querySelector('[itemprop="name"], .product-name, .product-title, h1, h2, h3, h4');
      const brandNode =
        first(card, custom.brand) ||
        card.querySelector(
          '[itemprop="brand"], [data-brand], .product-brand, .brand, .vendor, [class*="brand"], [class*="vendor"]',
        );
      const name = clean(
        nameNode?.textContent ||
          link?.getAttribute('aria-label') ||
          link?.getAttribute('title') ||
          image?.getAttribute('alt'),
      );

      return {
        name,
        brand:
          clean(brandNode?.getAttribute('content') || brandNode?.textContent) ||
          clean(custom.brandValue),
        url: absoluteUrl(link?.getAttribute('href')),
        imageUrl: imageUrl(image),
      };
    });

    const combined = [...fromJsonLd, ...domProducts];
    const seen = new Set();
    return combined.filter((product) => {
      if (!product.name || !product.brand || !product.url || !product.imageUrl) return false;
      const key = product.url;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, selectors);
}

async function main() {
  const options = readArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(usage());
    return;
  }
  if (!options.url) throw new Error(`A listing page URL is required.\n\n${usage()}`);
  const targetUrl = validateUrl(options.url);

  const browser = await chromium.launch({ headless: !options.headed });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage();
    page.setDefaultTimeout(options.timeout);

    const response = await page.goto(targetUrl, {
      waitUntil: 'domcontentloaded',
      timeout: options.timeout,
    });
    if (response && !response.ok()) {
      throw new Error(`Page returned HTTP ${response.status()}: ${targetUrl}`);
    }
    await page.waitForLoadState('networkidle', { timeout: Math.min(options.timeout, 10_000) }).catch(() => {});
    if (options.waitFor) await page.waitForSelector(options.waitFor);
    await scrollPage(page, options.scrollCount);

    const products = await extractProducts(page, options);
    if (products.length === 0) {
      throw new Error(
        'No complete products found. Supply --item, --name, --brand, --link, and --image selectors for this site.',
      );
    }

    const json = `${JSON.stringify(products, null, 2)}\n`;
    if (options.output) await writeFile(options.output, json, 'utf8');
    else process.stdout.write(json);
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  process.stderr.write(`Error: ${error.message}\n`);
  process.exitCode = 1;
});
