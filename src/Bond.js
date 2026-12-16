function bondPrice(isin, stockExchange) {
  if (!isin || isin.trim() === "") {
    throw new Error("bondPrice: missing ISIN.");
  }

  if (!stockExchange || stockExchange.trim() === "") {
    throw new Error("bondPrice: missing MIC (stock exchange).");
  }

  try {
    let price;

    if (stockExchange === "XMUN") {
      price = bondPriceGettexByIsin(isin);
    } else if (stockExchange === "TGAT") {
      price = fetchTradegatePrice(isin);
    } else if (stockExchange === "MOTX" || stockExchange === "XMOT") {
      price = bondPriceBorsaItaliana(isin);
    } else if (stockExchange === "XLON") {
      price = bondPriceLSE(isin);
    } else {
      price = bondPriceEuronext(isin, stockExchange);
    }

    if (typeof price !== "number" || !Number.isFinite(price) || price <= 0) {
      throw new Error("Price not available or invalid.");
    }

    savePrice(isin + "_" + stockExchange, price);
    return price;

  } catch (err) {
    Logger.log("ERROR bondPrice(" + isin + "@" + stockExchange + "): " + err.message);
    return loadPrice(isin + "_" + stockExchange);
  }
}


function bondPriceBorsaItaliana(isin) {
  try {
    const response = UrlFetchApp.fetch(
      URL_BOND + isin + ".html?lang=it",
      { muteHttpExceptions: true }
    );

    if (response.getResponseCode() !== 200) {
      throw new Error("HTTP error: " + response.getResponseCode());
    }

    const matches = response.getContentText().match(REGEX_BOND_PRICE);

    if (!matches || matches.length === 0) {
      throw new Error("Price not found.");
    }

    const price = parseFloat(
      matches[0].replace(/\./g, "").replace(",", ".")
    );

    if (isNaN(price)) {
      throw new Error("Invalid price: " + matches[0]);
    }

    if (price === 0) {
      throw new Error("Price is 0: bond not traded.");
    }

    return price;

  } catch (err) {
    Logger.log("ERROR bondPriceBorsaItaliana(" + isin + "): " + err.message);
    return null;
  }
}


function getRicFromIsinGettex(isin) {
  try {
    const url =
      "https://lseg-widgets.financial.com/rest/api/find/securities" +
      "?search=" + encodeURIComponent(isin) +
      "&searchFor=ISIN&exchanges=GTX&fids=q.RIC,x._TYPE,x._ISIN&pageSize=5&pageNo=0";

    const rows = lsegFetch(url, getGettexJwt())?.data;

    if (!rows || rows.length === 0) {
      throw new Error("No RIC found.");
    }

    const ric = (rows.find(r => r["x._TYPE"] === "BOND") || rows[0])["q.RIC"];

    if (!ric) {
      throw new Error("RIC missing.");
    }

    return ric;

  } catch (e) {
    Logger.log("ERROR getRicFromIsinGettex(" + isin + "): " + e.message);
    return null;
  }
}


function bondPriceGettexByIsin(isin) {
  try {
    const ric = getRicFromIsinGettex(isin);

    if (!ric) {
      return null;
    }

    return getGettexBondLastPrice(ric);

  } catch (e) {
    Logger.log("ERROR bondPriceGettexByIsin(" + isin + "): " + e.message);
    return null;
  }
}


function getInstrumentDataLSE(isin) {
  const normalizedIsin = String(isin || "").trim().toUpperCase();

  if (!normalizedIsin) {
    throw new Error("Missing ISIN.");
  }

  const payload = {
    apiBody: {
      type: "instrument, issuer, page, document, news",
      group: true
    },
    quickFilterText: normalizedIsin
  };

  const options = {
    method: "post",
    contentType: "application/json",
    headers: {
      Accept: "application/json",
      Origin: "https://www.londonstockexchange.com",
      Referer: "https://www.londonstockexchange.com/"
    },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  };

  const response = UrlFetchApp.fetch(URL_LSE_SEARCH_API, options);
  const statusCode = response.getResponseCode();
  const responseText = response.getContentText();

  if (statusCode !== 200) {
    throw new Error(
      "LSE Search API HTTP " + statusCode + ": " +
      responseText.substring(0, 500)
    );
  }

  let json;

  try {
    json = JSON.parse(responseText);
  } catch (e) {
    throw new Error("Invalid LSE JSON response: " + e.message);
  }

  const results =
    json &&
    json.Data &&
    json.Data.instrument &&
    json.Data.instrument.results;

  if (!Array.isArray(results) || results.length === 0) {
    throw new Error("No instrument found for ISIN " + normalizedIsin);
  }

  const instrument = results.find(function(item) {
    return item.isin &&
      String(item.isin).trim().toUpperCase() === normalizedIsin;
  });

  if (!instrument) {
    throw new Error("ISIN not found in LSE results: " + normalizedIsin);
  }

  return instrument;
}


function getTidmFromIsinLSE(isin) {
  try {
    const instrument = getInstrumentDataLSE(isin);

    if (!instrument.tidm) {
      throw new Error("TIDM missing from LSE response.");
    }

    return instrument.tidm;

  } catch (e) {
    Logger.log("ERROR getTidmFromIsinLSE(" + isin + "): " + e.message);
    return null;
  }
}


function bondPriceLSE(isin) {
  try {
    const instrument = getInstrumentDataLSE(isin);

    if (
      instrument.price === null ||
      instrument.price === undefined ||
      instrument.price === ""
    ) {
      throw new Error("LSE price not available for " + isin);
    }

    const price = Number(
      String(instrument.price).replace(",", ".")
    );

    if (!Number.isFinite(price) || price <= 0) {
      throw new Error("Invalid LSE price: " + instrument.price);
    }

    Logger.log(
      "LSE " + isin +
      " | TIDM: " + (instrument.tidm || "N/A") +
      " | Price: " + price +
      " | Currency: " + (instrument.currency || "N/A")
    );

    return price;

  } catch (e) {
    Logger.log("ERROR bondPriceLSE(" + isin + "): " + e.message);
    return null;
  }
}


function bondPriceEuronext(isin, stockExchange) {
  const maxRetries = 8;
  const retryDelayMs = 5000;

  const url =
    URL_EURONEXT_API +
    "?isin=" + encodeURIComponent(isin) +
    "&mic=" + encodeURIComponent(stockExchange);

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    const r = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    const code = r.getResponseCode();

    if (code !== 200) {
      throw new Error("Euronext HTTP error: " + code);
    }

    const json = JSON.parse(r.getContentText());
    const price = json?.price;

    if (price && !isNaN(price)) {
      return price;
    }

    if (json?.status === "pending") {
      Logger.log(
        "Euronext pending, attempt " + attempt + "/" + maxRetries
      );

      Utilities.sleep(retryDelayMs);
      continue;
    }

    throw new Error("Euronext invalid response: " + JSON.stringify(json));
  }

  throw new Error("Euronext timeout after " + maxRetries + " attempts.");
}
