/**
 * Cookie consent + broadband packages page handler
 * ------------------------------------------------
 * - Robust element watcher (MutationObserver) for cards and late-loaded DOM.
 * - Adds "Anytime chatter" (Phone) upsell UI on non-Volt product cards.
 * - Handles price updates on card and drawer, including PR increase copy.
 * - Hooks cookie consent flow to start observers when functional cookies are accepted.
 * - PUTs to customise basket when "Add to basket" is clicked and Phone is added.
 */

(function () {
  "use strict";

  /*** ---------------------------------------------------------------------- ***/
  /*** Configuration & Selectors                                               ***/
  /*** ---------------------------------------------------------------------- ***/

  const CONFIG = {
    pageMatchSubstring: "virginmedia.com/broadband/packages",
    prPriceIncrease: 4, // £ increase from April 2027
    phoneAddonPrice: 8, // £/month for "Anytime chatter"
    waitTimeoutMs: 10000,
    cookie: {
      consentGroup: "consentGroup",
      functionalFlag: "func:1",
      correlationId: "onlinesales-correlation-id",
    },
    endpoints: {
      customiseBasket:
        "https://api.vmo2digital.co.uk/edmsa/v1/session/basket/customise",
    },
    headers: {
      "Content-Type": "application/json",
      "dapi-appid": "hOOfTwHKZnX7PSB4FGwg8Be10xMd9VLPTAz3GhEE24X2s1MP",
      "dapi-channelid": "ONLINESALES",
      "dapi-clientsecret":
        "2j48Dld8yQyt6UibGQ1nC75GZJWmUNV8SoaOWkMCzJm03IiAgGvxugS7UP1BA2uW",
    },
    feature: {
      logPrefix: "[Packages/Phone-Upsell]",
    },
  };

  const SELECTORS = {
    // Product card
    productCard: 'div[data-role="card"][data-cy="product-card-horizontal"]',
    cardDesc: 'div[data-cy="product-card-horizontal-description-items"]',
    cardFooter: (descEl) => descEl?.nextElementSibling || null,
    cardPriceTile: 'span[data-cy="discounted-main-price-tile"]',
    cardFindOutMore: 'button[data-cy="horizontal-show-more-link"]',
    cardPRNewPrice:
      'div[data-cy="product-card-horizontal-price-increase"] div[data-cy="short-description"] div[data-cy="horizontal-product-card-price-increase"] span:last-of-type strong',
    cardPRNewPriceMobile:
      'div[data-cy="product-card-horizontal-price"] span:last-of-type strong',
    addToBasket: 'button[data-cy="horizontal-add-to-basket-cta"]',

    // Drawer
    drawerRoot: 'div[data-cy="drawer-product-info"]',
    drawerBg: '[data-cy="drawer-product-info-background"]',
    drawerCloseBtn: '[data-cy="drawer-close-button"]',
    drawerPriceSection: 'div[data-cy="drawer-product-info-vmprice-section"]',
    drawerPRDescription:
      '[data-cy="drawer-product-info-vmprice-description"] ul li:first-of-type',
    drawerPriceTile: 'span[data-cy="discounted-main-price-tile"]',
    drawerPRNewPrice: 'span[data-testid="price-changes"]:last-of-type strong',
    drawerAddToBasketBtn: 'button[data-cy="horizontal-add-to-basket-cta"]',
    drawerItemsWrapper: 'div[data-testid="drawer-product-info-items"]',
    drawerItemSections: 'div[data-cy="drawer-product-info-item-section"]',

    // Cookie
    cookiePrompt: "#cookiePrompt",
    cookieOptInBtn: "#privacy_pref_optin",

    // Internal (upsell UI)
    phoneUpsellContainer: ".phone-upsell-container",
  };

  let isInitialized = false;

  const phoneBundleMapping = {
    6139: 6268,
    6225: 6442,
    4684: 40478,
    6181: 6354,
    5001: 5048,
  };

  const getMappedValue = (key) => phoneBundleMapping[key] || null;

  /*** ---------------------------------------------------------------------- ***/
  /*** Utilities                                                               ***/
  /*** ---------------------------------------------------------------------- ***/

  /**
   * Waits for a single element that matches selector within parent (polling).
   * Useful when you need exactly one element and can’t rely on observers.
   */
  const waitForElement = (
    selector,
    parent = document,
    timeout = CONFIG.waitTimeoutMs
  ) => {
    return new Promise((resolve, reject) => {
      const started = Date.now();
      const tick = () => {
        const el = parent.querySelector(selector);
        if (el) return resolve(el);
        if (Date.now() - started >= timeout) {
          return reject(new Error(`Timeout waiting for element: ${selector}`));
        }
        setTimeout(tick, 100);
      };
      tick();
    });
  };

  /**
   * Watches the target subtree for elements matching the selector and runs
   * callback once per element (ensured by WeakSet).
   */
  const watchForElements = (selector, target, callback) => {
    const processed = new WeakSet();

    const processRoot = (root) => {
      const list = root.querySelectorAll?.(selector) || [];
      list.forEach((el) => {
        if (!processed.has(el)) {
          try {
            callback(el);
            processed.add(el);
          } catch (err) {
            console.error(
              `${CONFIG.feature.logPrefix} callback error for`,
              el,
              err
            );
          }
        }
      });
    };

    // Process existing
    processRoot(target);

    // Observe future mutations
    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (!m.addedNodes?.length) continue;
        for (const node of m.addedNodes) {
          if (node.nodeType !== Node.ELEMENT_NODE) continue;
          if (node.matches?.(selector) && !processed.has(node)) {
            try {
              callback(node);
              processed.add(node);
            } catch (err) {
              console.error(
                `${CONFIG.feature.logPrefix} callback error for`,
                node,
                err
              );
            }
          }
          processRoot(node);
        }
      }
    });

    observer.observe(target, { childList: true, subtree: true });
    console.log(
      `${CONFIG.feature.logPrefix} Observer started for "${selector}"`
    );
    return observer; // consumer can disconnect if needed
  };

  /** Cookie helpers */
  const getCookie = (name) => {
    const value = `; ${document.cookie}`;
    const parts = value.split(`; ${name}=`);
    if (parts.length === 2) return parts.pop()?.split(";").shift() || null;
    return null;
  };

  const checkFunctionalCookies = () => {
    const group = getCookie(CONFIG.cookie.consentGroup);
    return Boolean(group && group.includes(CONFIG.cookie.functionalFlag));
  };

  /** Parse "£xx.yy" → number */
  const toNumberPrice = (priceString) => {
    if (!priceString) return undefined;
    const clean = priceString.replace(/[^\d.]/g, "");
    return clean ? Number(clean) : undefined;
  };

  /** Generate UUID (crypto.randomUUID fallback) */
  const getUUID = () => {
    if (typeof crypto?.randomUUID === "function") return crypto.randomUUID();
    // Fallback preserves your current behavior
    return ([1e7] + -1e3 + -4e3 + -8e3 + -1e11).replace(/[018]/g, (c) =>
      (
        c ^
        (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))
      ).toString(16)
    );
  };

  /** Safely update a price tile that looks like: [textNode "£XX"][span ".YY"] */
  const updatePriceTile = (priceTileEl, numericPrice) => {
    if (!priceTileEl || typeof numericPrice !== "number") return;

    const str = Number(numericPrice).toFixed(2);
    const [intPart, decPart] = str.split(".");

    // Find the first text node to replace "£XX"
    const textNode = Array.from(priceTileEl.childNodes).find(
      (n) => n.nodeType === Node.TEXT_NODE
    );
    if (textNode) textNode.nodeValue = `£${intPart}`;

    // Find the decimals span, replace with ".YY"
    const decimalsEl = priceTileEl.querySelector("span");
    if (decimalsEl) decimalsEl.textContent = `.${decPart}`;
  };

  /*** ---------------------------------------------------------------------- ***/
  /*** Price calculation helpers                                               ***/
  /*** ---------------------------------------------------------------------- ***/

  const calcBundlePrice = (base, isPhoneAdded) =>
    isPhoneAdded ? base + CONFIG.phoneAddonPrice : base;

  const calcPRPrice = (base, isPhoneAdded) =>
    calcBundlePrice(base, isPhoneAdded) + CONFIG.prPriceIncrease;

  /*** ---------------------------------------------------------------------- ***/
  /*** UI: Card-level phone upsell                                             ***/
  /*** ---------------------------------------------------------------------- ***/

  const createPhoneUpsellNode = (card) => {
    const phoneDiv = document.createElement("div");
    phoneDiv.classList.add("phone-upsell-container");
    phoneDiv.innerHTML = `
      <p class="phone-upsell-title">
        <img src="https://www.virginmedia.com/vm-upper-funnel/assets/icons/phone-thick.svg" alt="Phone"/>
        <span>Anytime chatter</span>
      </p>
      <p class="phone-upsell-description">Calls to UK landline and mobiles</p>
      <button class="phone-upsell-cta">+ £${CONFIG.phoneAddonPrice} a month</button>
    `;

    const addPhoneBtn = phoneDiv.querySelector(".phone-upsell-cta");
    const priceTile = card.querySelector(SELECTORS.cardPriceTile);

    // Capture & store original bundle price once
    let basePrice = toNumberPrice(priceTile?.innerText || "");
    if (!basePrice) return phoneDiv; // nothing to wire up

    const ogAttr = addPhoneBtn.getAttribute("data-original-price") || "";
    if (!ogAttr)
      addPhoneBtn.setAttribute("data-original-price", String(basePrice));

    addPhoneBtn.addEventListener("click", () => {
      const isAdded = addPhoneBtn.classList.contains("phone-added");
      // Toggle CTA
      addPhoneBtn.innerHTML = !isAdded
        ? `<span>Remove</span> <img src="https://cdn.optimizely.com/img/22744560884/00bff279e7c14475b8baf6f02d836c31.svg" alt="Added"/>`
        : `+ £${CONFIG.phoneAddonPrice} a month`;
      addPhoneBtn.classList.toggle("phone-added");

      // Apply price deltas on the card
      const originalBase = Number(
        addPhoneBtn.getAttribute("data-original-price")
      );
      handleCardPriceUpdate(
        card,
        originalBase,
        isAdded /* was added before click */
      );
    });

    return phoneDiv;
  };

  const insertPhoneUpsellIntoCard = (card) => {
    const desc = card.querySelector(SELECTORS.cardDesc);
    if (!desc) return;

    const footer = SELECTORS.cardFooter(desc);
    const wrapper = document.createElement("div");
    wrapper.classList.add("phone-checkout-wrapper");

    // Create upsell node
    const phoneNode = createPhoneUpsellNode(card);
    if (!phoneNode) return;

    // Insert wrapper after description and move footer inside
    desc.insertAdjacentElement("afterend", wrapper);
    wrapper.appendChild(phoneNode);
    if (footer) wrapper.appendChild(footer);
  };

  /** Update price on the card (bundle + PR copy) */
  const handleCardPriceUpdate = (card, originalBase, isAddedBeforeClick) => {
    // If the button was already added, clicking means remove, so new state = NOT added
    const isPhoneNowAdded = !isAddedBeforeClick;

    // Basket/main price
    const newBundle = calcBundlePrice(originalBase, isPhoneNowAdded);
    updatePriceTile(card.querySelector(SELECTORS.cardPriceTile), newBundle);

    // PR price copy (desktop + mobile)
    const newPR = calcPRPrice(originalBase, isPhoneNowAdded);
    const prDesktop = card.querySelector(SELECTORS.cardPRNewPrice);
    const prMobile = card.querySelector(SELECTORS.cardPRNewPriceMobile);
    if (prDesktop) prDesktop.innerText = `£${Number(newPR).toFixed(2)}`;
    if (prMobile) prMobile.innerText = `£${Number(newPR).toFixed(2)}`;
  };

  /*** ---------------------------------------------------------------------- ***/
  /*** UI: Drawer (Find out more)                                              ***/
  /*** ---------------------------------------------------------------------- ***/

  const addDrawerPhoneAccordion = () => {
    const parent = document.querySelector(SELECTORS.drawerItemsWrapper);
    const sections = parent
      ? parent.querySelectorAll(SELECTORS.drawerItemSections)
      : [];
    const last = sections[sections.length - 1] || null;
    if (!last) return;

    const phoneAccordion = document.createElement("div");
    phoneAccordion.classList.add("phone-accordion");
    phoneAccordion.innerHTML = `
      <button class="acc-title" type="button" aria-expanded="false">
        <div class="acc-title__content">
          <img src="https://www.virginmedia.com/vm-upper-funnel/assets/icons/phone-thick.svg" alt="Phone"/>
          <span class="text">Anytime chatter</span>
          <span class="icon">
            <svg data-testid="icon" data-name="FasChevronDown" viewBox="0 0 512 512" aria-hidden="true">
              <path d="M233.4 406.6c12.5 12.5 32.8 12.5 45.3 0l192-192c12.5-12.5 12.5-32.8 0-45.3s-32.8-12.5-45.3 0L256 338.7 86.6 169.4c-12.5-12.5-32.8-12.5-45.3 0s-12.5 32.8 0 45.3l192 192z"></path>
            </svg>
          </span>
        </div>
      </button>
      <div class="acc-content">
        <div class="acc-content__description">
          <ul>
            <li><p>Calls to UK landline and mobiles</p></li>
          </ul>
        </div>
      </div>
    `;

    const accBtn = phoneAccordion.querySelector("button.acc-title");
    accBtn?.addEventListener("click", () => {
      const accContent = phoneAccordion.querySelector(".acc-content");
      const icon = phoneAccordion.querySelector("span.icon");

      accContent && accContent.classList.toggle("open");
      icon && icon.classList.toggle("toggle-up-down");
    });

    last.insertAdjacentElement("beforebegin", phoneAccordion);
  };

  const updateDrawerPrices = (drawer, isPhoneAdded, originalBase) => {
    const newBundle = calcBundlePrice(originalBase, isPhoneAdded);
    const newPR = calcPRPrice(originalBase, isPhoneAdded);

    waitForElement(SELECTORS.drawerPriceSection, drawer).then((section) => {
      // Update description copy: "£xx a month. Increasing to £yy a month from April 2027."
      const desc = section.querySelector(SELECTORS.drawerPRDescription);
      if (desc) {
        if (isPhoneAdded) {
          desc.innerText = `£${Number(newBundle).toFixed(
            2
          )} a month. Increasing to £${Number(newPR).toFixed(
            2
          )} a month from April 2027.`;
        } else {
          // fallback to original copy (without phone)
          desc.innerText = `£${Number(originalBase).toFixed(
            2
          )} a month. Increasing to £${Number(
            originalBase + CONFIG.prPriceIncrease
          ).toFixed(2)} a month from April 2027.`;
        }
      }

      // Update basket/main price tile
      waitForElement(SELECTORS.drawerPriceTile, drawer).then((priceTile) => {
        updatePriceTile(priceTile, newBundle);
        // Update PR new price (if present)
        const prEl = drawer.querySelector(SELECTORS.drawerPRNewPrice);
        if (prEl) prEl.innerText = `£${Number(newPR).toFixed(2)}`;
      });
    });
  };

  const applyDrawerUIChanges = (drawer, isPhoneAdded, originalBase) => {
    if (isPhoneAdded) addDrawerPhoneAccordion();
    updateDrawerPrices(drawer, isPhoneAdded, originalBase);
  };

  /*** ---------------------------------------------------------------------- ***/
  /*** Network: Add phone to basket                                            ***/
  /*** ---------------------------------------------------------------------- ***/

  const addPhoneToBasket = () => {
    console.log(`${CONFIG.feature.logPrefix} PUT /customise (add phone)`);
    const conversationId = getCookie(CONFIG.cookie.correlationId);
    if (!conversationId) {
      console.error(`${CONFIG.feature.logPrefix} conversationId is null`);
      return;
    }

    const headers = {
      ...CONFIG.headers,
      "dapi-correlationid": conversationId,
      "dapi-requestid": getUUID(),
      "dapi-requesttimestamp": new Date().toISOString(),
    };

    fetch(CONFIG.endpoints.customiseBasket, {
      method: "PUT",
      headers,
      body: JSON.stringify({ bundleId: "6442" }),
    })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP error! ${res.status}`);
        return res.json();
      })
      .then((data) => console.log(`${CONFIG.feature.logPrefix} Success:`, data))
      .catch((err) => console.error(`${CONFIG.feature.logPrefix} Error:`, err));
  };

  /*** ---------------------------------------------------------------------- ***/
  /*** Card processor (main per-card logic)                                    ***/
  /*** ---------------------------------------------------------------------- ***/

  const attachMappedAddToBasket = (card, drawer = null) => {
    const btn = drawer
      ? drawer.querySelector(SELECTORS.addToBasket)
      : card.querySelector(SELECTORS.addToBasket);
    if (!btn) return;

    btn.addEventListener("click", (e) => {
      const phoneCTA = card.querySelector(".phone-upsell-cta");
      const isAdded = phoneCTA?.classList.contains("phone-added");
      if (!isAdded) return;

      const baseId = card.getAttribute("data-product-id");
      const mappedId = getMappedValue(baseId);
      if (!mappedId) return;

      const mappedBtn = document.querySelector(
        `${SELECTORS.productCard}[data-product-id="${mappedId}"] ${SELECTORS.addToBasket}`
      );
      if (!mappedBtn) return;

      e.preventDefault();
      e.stopImmediatePropagation();
      mappedBtn.click();
    });
  };

  const processSingleCard = (card) => {
    // Skip masked test areas
    if (card.closest(".cro-mask")) return;

    const productType = (
      card.getAttribute("data-product-type") || ""
    ).toLowerCase();

    // Add upsell only for non-Volt
    if (!productType.includes("volt")) {
      if (!card.querySelector(SELECTORS.phoneUpsellContainer)) {
        insertPhoneUpsellIntoCard(card);
        attachMappedAddToBasket(card);
      }
    }

    // Wire "Find out more" (drawer)
    const findOutMoreLink = card.querySelector(SELECTORS.cardFindOutMore);
    if (findOutMoreLink && !findOutMoreLink.dataset.eventAttached) {
      findOutMoreLink.dataset.eventAttached = "true"; // prevent double-binding

      findOutMoreLink.addEventListener("click", () => {
        // Delay until the upsell CTA in the card exists (it does already, but keep consistent)
        waitForElement(".phone-upsell-cta", card)
          .then((cta) => {
            const isPhoneAdded = cta.classList.contains("phone-added");
            const originalBase = Number(
              cta.getAttribute("data-original-price")
            );

            // Wait for drawer to appear
            waitForElement(SELECTORS.drawerRoot)
              .then(() => {
                const drawer = document.querySelector(SELECTORS.drawerRoot);
                applyDrawerUIChanges(drawer, isPhoneAdded, originalBase);

                // When drawer closes, restore card prices based on current state
                const drawerBg = document.querySelector(SELECTORS.drawerBg);
                const drawerClose = drawer.querySelector(
                  SELECTORS.drawerCloseBtn
                );

                const restoreCard = () =>
                  setTimeout(() => {
                    // The original logic reapplies with inverse of isPhoneAdded at open time
                    handleCardPriceUpdate(card, originalBase, !isPhoneAdded);
                  }, 100);

                drawerBg?.addEventListener("click", restoreCard, {
                  once: true,
                });
                drawerClose?.addEventListener("click", restoreCard, {
                  once: true,
                });

                // Add to basket handler (only when phone is added)
                waitForElement(SELECTORS.drawerAddToBasketBtn, drawer)
                  .then((btn) => {
                    attachMappedAddToBasket(card, drawer);
                  })
                  .catch((e) =>
                    console.error(
                      `${CONFIG.feature.logPrefix} Drawer add-to-basket not found:`,
                      e
                    )
                  );
              })
              .catch((e) =>
                console.error(
                  `${CONFIG.feature.logPrefix} Drawer not found:`,
                  e
                )
              );
          })
          .catch((e) =>
            console.error(
              `${CONFIG.feature.logPrefix} Upsell CTA not found:`,
              e
            )
          );
      });
    }
  };

  /*** ---------------------------------------------------------------------- ***/
  /*** Cookie consent flow                                                     ***/
  /*** ---------------------------------------------------------------------- ***/

  const handleCookieConsent = () => {
    waitForElement(SELECTORS.cookiePrompt)
      .then(() => {
        const optInBtn = document.querySelector(SELECTORS.cookieOptInBtn);
        if (optInBtn) {
          optInBtn.addEventListener("click", () => {
            watchForElements(
              SELECTORS.productCard,
              document.body,
              processSingleCard
            );
          });
        }
        // (rest of cookie handling if needed)
      })
      .catch(() =>
        console.warn(`${CONFIG.feature.logPrefix} Cookie prompt not found`)
      );
  };

  /*** ---------------------------------------------------------------------- ***/
  /*** Init                                                                    ***/
  /*** ---------------------------------------------------------------------- ***/

  const init = () => {
    if (isInitialized) return;
    isInitialized = true;

    // Only run on broadband packages page
    if (!window.location.href.includes(CONFIG.pageMatchSubstring)) return;

    console.log(`${CONFIG.feature.logPrefix} Initializing on packages page`);

    if (checkFunctionalCookies()) {
      console.log(
        `${CONFIG.feature.logPrefix} Functional cookies accepted — observing cards`
      );
      watchForElements(SELECTORS.productCard, document.body, processSingleCard);
    } else {
      console.log(
        `${CONFIG.feature.logPrefix} Functional cookies not accepted — waiting for consent`
      );
      handleCookieConsent();
    }
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
