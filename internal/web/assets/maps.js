/* GPS routes use Web Mercator and public OpenStreetMap tiles, on user request. */
(function (scope) {
  "use strict";
  function route(root, points) {
    const E = (tag, cls, text) => {
      const e = document.createElement(tag);
      if (cls) e.className = cls;
      if (text !== undefined) e.textContent = text;
      return e;
    };
    if (!points?.length) {
      root.append(E("p", "note", "GPS-маршрут отсутствует в записи."));
      return;
    }
    const section = E("section", "activity-map-section"),
      b = E("button", "", "Показать маршрут на карте"),
      map = E("div", "activity-map"),
      ns = "http://www.w3.org/2000/svg";
    b.type = "button";
    section.append(
      b,
      E(
        "p",
        "note",
        "Подложка карты загружается с OpenStreetMap после нажатия.",
      ),
    );
    root.append(section);
    b.addEventListener(
      "click",
      () => {
        b.disabled = true;
        const coords = points.filter(
          (p) =>
            Number.isFinite(p.latitude) &&
            Number.isFinite(p.longitude) &&
            Math.abs(p.latitude) <= 85.0511 &&
            Math.abs(p.longitude) <= 180,
        );
        if (!coords.length) {
          b.textContent = "Нет координат для карты";
          return;
        }
        const project = (p) => {
            const lat = (p.latitude * Math.PI) / 180;
            return [
              (p.longitude + 180) / 360,
              (1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2,
            ];
          },
          xy = coords.map(project),
          xs = xy.map((p) => p[0]),
          ys = xy.map((p) => p[1]),
          minX = xs.reduce((a, b) => Math.min(a, b), Infinity),
          maxX = xs.reduce((a, b) => Math.max(a, b), -Infinity),
          minY = ys.reduce((a, b) => Math.min(a, b), Infinity),
          maxY = ys.reduce((a, b) => Math.max(a, b), -Infinity),
          cx = (minX + maxX) / 2,
          cy = (minY + maxY) / 2,
          w = 640,
          h = 360;
        let z = 16;
        while (
          z > 1 &&
          ((maxX - minX) * 256 * 2 ** z > w - 70 ||
            (maxY - minY) * 256 * 2 ** z > h - 70)
        )
          z--;
        const scale = 256 * 2 ** z,
          ox = cx * scale - w / 2,
          oy = cy * scale - h / 2,
          svg = document.createElementNS(ns, "svg");
        svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
        svg.setAttribute("role", "img");
        svg.setAttribute(
          "aria-label",
          "Маршрут тренировки на карте OpenStreetMap",
        );
        for (let x = Math.floor(ox / 256); x <= Math.floor((ox + w) / 256); x++)
          for (
            let y = Math.floor(oy / 256);
            y <= Math.floor((oy + h) / 256);
            y++
          ) {
            if (y < 0 || y >= 2 ** z) continue;
            const tile = E("img", "map-tile");
            tile.alt = "";
            tile.referrerPolicy = "origin";
            tile.decoding = "async";
            tile.style.left = ((x * 256 - ox) / w) * 100 + "%";
            tile.style.top = ((y * 256 - oy) / h) * 100 + "%";
            tile.style.width = (256 / w) * 100 + "%";
            tile.style.height = (256 / h) * 100 + "%";
            tile.setAttribute(
              "src",
              `https://tile.openstreetmap.org/${z}/${((x % 2 ** z) + 2 ** z) % 2 ** z}/${y}.png`,
            );
            map.append(tile);
          }
        const path = document.createElementNS(ns, "path");
        let commands = "";
        for (let i = 0; i < xy.length; i++) {
          if (
            i % Math.max(1, Math.floor(xy.length / 6000)) &&
            i !== xy.length - 1
          )
            continue;
          const p = xy[i],
            previous = i ? xy[i - 1] : null,
            breakLine =
              !previous ||
              Math.abs(p[0] - previous[0]) > 0.5 ||
              coords[i].time - coords[i - 1].time > 300;
          commands +=
            (breakLine ? "M" : "L") +
            (p[0] * scale - ox).toFixed(2) +
            "," +
            (p[1] * scale - oy).toFixed(2);
        }
        path.setAttribute("d", commands);
        path.setAttribute("class", "gps-route");
        svg.append(path);
        const attr = E("a", "map-credit", "© OpenStreetMap contributors");
        attr.href = "https://www.openstreetmap.org/copyright";
        attr.target = "_blank";
        attr.rel = "noopener noreferrer";
        map.append(svg, attr);
        section.append(map);
        b.remove();
      },
      { once: true },
    );
  }
  scope.GSignMaps = { route };
})(window);
