# Playwright product scraper

Scrapes product names, brands, product page URLs, and image URLs from a
listing/category page and emits JSON. The default target is the public
[Scraping Sandbox](https://scrapingsandbox.com/), which explicitly permits browser
automation practice.

## Install

```sh
npm install
npx playwright install chromium
```

## Run

Pass the **web page URL containing the listings**:

```sh
npm run scrape -- https://scrapingsandbox.com/
```

Write the JSON to a file:

```sh
npm run scrape -- https://scrapingsandbox.com/ --output products.json
```

The output shape is:

```json
[
  {
    "name": "Example product",
    "brand": "Example brand",
    "url": "https://shop.example/products/example-product",
    "imageUrl": "https://shop.example/images/example-product.jpg"
  }
]
```

The scraper first checks structured Product JSON-LD, then uses common product-card
markup. For a site with different markup, provide CSS selectors:

```sh
npm run scrape -- 'https://shop.example/bags' \
  --item '.product-card' \
  --name '.product-card__title' \
  --brand '.product-card__brand' \
  --link 'a.product-card__link' \
  --image 'img.product-card__image' \
  --wait-for '.product-card' \
  --output products.json
```

Selectors for `--name`, `--brand`, `--link`, and `--image` are evaluated within
each `--item`. Use `--scroll-count 10` for an infinite-scroll page or `--headed`
while debugging selectors.

If a designer page contains only one brand and does not repeat it inside every
product card, set it once with `--brand-value 'Brand name'`.

An image URL by itself is normally just an asset and does not contain the listing
page DOM. If by "image URL" you mean a direct `.jpg`, `.png`, or CDN URL, you must
instead provide the category/search page that contains the product listings.

Only scrape sites you are permitted to access, and respect their terms, robots
rules, and rate limits.
