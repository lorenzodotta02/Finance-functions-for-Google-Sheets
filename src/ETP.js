function etpPriceByIsinAndExchange(isin, mic, currency) {
  const key = isin + "_" + mic;

  const cfg = MIC_TABLE[mic];
  if (!cfg) throw new Error("Unsupported MIC: " + mic);

  if (currency && mic.toUpperCase() !== "XLON") {
    throw new Error(
      "'currency' parameter is only supported for XLON (London Stock Exchange). " +
      "Received exchange: " + mic
    );
  }

  try {
    const targetExchange = cfg.jetf.toUpperCase();

    if (targetExchange === EXCHANGE_TRADEGATE) {
      const price = fetchTradegatePrice(isin);

      if (!price) throw new Error("TRADEGATE: no price");

      savePrice(key, price);
      return price;
    }

    const ticker = resolveTickerByExchange(
      isin,
      targetExchange,
      currency
    );

    if (!ticker) {
      throw new Error("Ticker not found for " + targetExchange);
    }

    if (targetExchange === EXCHANGE_GETTEX) {
      const ric = ticker + GETTEX_RIC_SUFFIX;

      Logger.log("GETTEX RIC: " + ric);

      const price = etpPriceGettex(isin, ric);

      if (!price) throw new Error("GETTEX: no price");

      savePrice(key, price);
      return price;
    }

    if (targetExchange === EXCHANGE_LSE) {
      const price = etpPriceLSE(ticker, currency);

      if (!price) throw new Error("LSE: no price");

      savePrice(key, price);
      return price;
    }

    if (!cfg.yf) {
      throw new Error("Yahoo Finance suffix missing for MIC: " + mic);
    }

    const yfTicker = ticker + cfg.yf;
    const price = fetchYahooPrice(yfTicker);

    if (!price) {
      throw new Error("Yahoo Finance: no price for " + yfTicker);
    }

    savePrice(key, price);
    return price;

  } catch (e) {
    Logger.log("ETP ERROR (" + key + "): " + e.message);
    return loadPrice(key);
  }
}


function etpPriceGettex(isin, ric) {
  try {
    if (!ric) throw new Error("Missing RIC");

    return getGettexMidPriceFromBidAsk(ric);

  } catch (e) {
    Logger.log("GETTEX error (" + isin + "): " + e.message);
    return null;
  }
}


function etpPriceLSE(ticker, currency) {
  const normalizedTicker = String(ticker).trim().toUpperCase();

  const payload = {
    apiBody: {
      type: "instrument, issuer, page, document, news",
      group: true
    },
    quickFilterText: normalizedTicker
  };

  const options = {
    method: "post",
    contentType: "application/json",
    payload: JSON.stringify(payload),
    headers: {
      Accept: "application/json",
      Origin: "https://www.londonstockexchange.com",
      Referer: "https://www.londonstockexchange.com/"
    },
    muteHttpExceptions: true
  };

  try {
    const response = UrlFetchApp.fetch(
      URL_LSE_SEARCH_API,
      options
    );

    const statusCode = response.getResponseCode();

    if (statusCode !== 200) {
      throw new Error("LSE HTTP error: " + statusCode);
    }

    const json = JSON.parse(response.getContentText());

    const instruments =
      json &&
      json.Data &&
      json.Data.instrument &&
      json.Data.instrument.results
        ? json.Data.instrument.results
        : [];

    const instrument = instruments.find(function(item) {
      return String(item.tidm || "").toUpperCase() === normalizedTicker;
    });

    if (!instrument) {
      throw new Error("Instrument not found: " + normalizedTicker);
    }

    Logger.log(
      "LSE instrument: " + JSON.stringify(instrument)
    );

    const instrumentCurrency = String(
      instrument.currency || ""
    ).toUpperCase();

    if (
      currency &&
      instrumentCurrency &&
      instrumentCurrency !== String(currency).toUpperCase()
    ) {
      throw new Error(
        "Currency mismatch. Requested: " +
        currency +
        ", received: " +
        instrumentCurrency
      );
    }

    // Remove thousands separators before converting to Number.
    const rawPrice = String(instrument.price || "")
      .replace(/,/g, "")
      .trim();

    const price = Number(rawPrice);

    if (!Number.isFinite(price) || price <= 0) {
      throw new Error(
        "Invalid LSE price: " + instrument.price
      );
    }

    Logger.log(
      "LSE price (" +
      normalizedTicker +
      "): " +
      price +
      " " +
      instrumentCurrency
    );

    return price;

  } catch (error) {
    Logger.log(
      "LSE error (" +
      normalizedTicker +
      "): " +
      error.message
    );

    throw error;
  }
}


function etpPriceByIsin(isin) {
  try {
    const url =
      URL_JUSTETF_QUOTE +
      isin + "/" +
      JUSTETF_QUOTE_PARAMS;

    const resp = UrlFetchApp.fetch(url, HTTP_OPTIONS);

    if (resp.getResponseCode() !== 200) {
      throw new Error("HTTP " + resp.getResponseCode());
    }

    const data = JSON.parse(resp.getContentText());

    const price = data?.[KEY_LATEST_QUOTE]?.[KEY_LATEST_QUOTE_RAW];

    if (!price || isNaN(price)) {
      throw new Error("Invalid JustETF price");
    }

    savePrice(isin, price);
    return price;

  } catch (e) {
    Logger.log("JUSTETF error (" + isin + "): " + e.message);
    return loadPrice(isin);
  }
}


function fetchYahooPrice(ticker) {
  try {
    const url = URL_YF + encodeURIComponent(ticker);

    const res = UrlFetchApp.fetch(
      url,
      { muteHttpExceptions: true }
    );

    if (res.getResponseCode() !== 200) {
      throw new Error("HTTP " + res.getResponseCode());
    }

    const data = JSON.parse(res.getContentText());

    const price = data?.chart?.result?.[0]?.meta?.regularMarketPrice;

    if (!price || isNaN(price)) {
      throw new Error("Invalid Yahoo Finance price");
    }

    return price;

  } catch (e) {
    Logger.log("Yahoo Finance error (" + ticker + "): " + e.message);
    return null;
  }
}


function resolveTickerByExchange(isin, targetExchange, currency) {
  const list = getTickersFromJustETF(isin);

  if (!list || !list.length) {
    return null;
  }

  const matches = list.filter(function(row) {
    return row.Exchange?.toUpperCase().includes(targetExchange);
  });

  if (!matches.length) {
    return null;
  }

  if (currency) {
    const normalizedCurrency = currency.toUpperCase();

    const currencyRows = matches.filter(function(row) {
      return row.Currency?.toUpperCase() === normalizedCurrency;
    });

    if (currencyRows.length) {
      const valid = currencyRows.find(function(row) {
        return row.Ticker && row.Ticker !== "-";
      });

      if (!valid) {
        throw new Error(
          "ETF not traded on " + targetExchange +
          " in currency " + normalizedCurrency
        );
      }

      return valid.Ticker.trim();
    }

    throw new Error(
      "Currency " + normalizedCurrency +
      " not available on " + targetExchange
    );
  }

  const firstValid = matches.find(function(row) {
    return row.Ticker && row.Ticker !== "-";
  });

  return firstValid ? firstValid.Ticker.trim() : null;
}


function etpPriceByTicker(ticker) {
  const key = "YF_" + ticker;

  try {
    const price = fetchYahooPrice(ticker);

    if (!price) {
      throw new Error("No price");
    }

    savePrice(key, price);
    return price;

  } catch (e) {
    Logger.log("Ticker error (" + ticker + "): " + e.message);
    return loadPrice(key);
  }
}
