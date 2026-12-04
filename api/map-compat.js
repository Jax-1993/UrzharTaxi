
/* TULPAR MAP — MapLibre compatibility layer */
(function () {
  const ml = window.maplibregl;

  if (!ml) {
    console.error("TULPAR MAP: MapLibre жүктелмеді");
    return;
  }

  class TulparMap {
    constructor(container, options = {}) {
      this._map = new ml.Map({
        container,
        style: "https://tiles.openfreemap.org/styles/liberty",
        center: options.center || [66.9237, 48.0196],
        zoom: options.zoom || 5,
        attributionControl: true,
        pitchWithRotate: true,
        dragRotate: true,
        maxZoom: 20
      });
    }

    getCenter() {
      const c = this._map.getCenter();
      return [c.lng, c.lat];
    }

    setCenter(coords) {
      this._map.setCenter(coords);
      return this;
    }

    setZoom(value) {
      this._map.setZoom(value);
      return this;
    }

    getZoom() {
      return this._map.getZoom();
    }

    setPadding(value) {
      this._map.setPadding(value);
      return this;
    }

    on(event, callback) {
      this._map.on(event, callback);
      return this;
    }

    emit(event) {
      this._map.fire(event);
    }

    fitBounds(bounds) {
      this._map.fitBounds(
        [bounds.southWest, bounds.northEast],
        { padding: bounds.padding || 40 }
      );
    }
  }

  class TulparMarker {
    constructor(map, options) {
      const element = document.createElement("div");
      element.innerHTML = options.html || "";

      if (options.zIndex) {
        element.style.zIndex = options.zIndex;
      }

      this.marker = new ml.Marker({
        element,
        anchor: "bottom"
      })
      .setLngLat(options.coordinates)
      .addTo(map._map);
    }

    destroy() {
      this.marker.remove();
    }
  }

  let lineCounter = 0;

  class TulparPolyline {
    constructor(map, options) {
      this.map = map;
      this.id = "tulpar-route-" + (++lineCounter);
      this.sourceId = this.id + "-source";
      this.coordinates = options.coordinates;
      this.width = options.width || 6;
      this.color = options.color || "#3b82f6";

      this.add();
    }

    add() {
      const m = this.map._map;

      const draw = () => {
        if (m.getSource(this.sourceId)) return;

        m.addSource(this.sourceId, {
          type: "geojson",
          data: {
            type: "Feature",
            properties: {},
            geometry: {
              type: "LineString",
              coordinates: this.coordinates
            }
          }
        });

        m.addLayer({
          id: this.id,
          type: "line",
          source: this.sourceId,
          layout: {
            "line-cap": "round",
            "line-join": "round"
          },
          paint: {
            "line-color": this.color,
            "line-width": this.width,
            "line-opacity": 0.95
          }
        });
      };

      if (m.isStyleLoaded()) draw();
      else m.once("load", draw);
    }

    destroy() {
      const m = this.map._map;

      if (m.getLayer(this.id)) m.removeLayer(this.id);
      if (m.getSource(this.sourceId)) m.removeSource(this.sourceId);
    }
  }

  window.mapgl = {
    Map: TulparMap,
    HtmlMarker: TulparMarker,
    Polyline: TulparPolyline
  };

  console.log("🐎 TULPAR MAP дайын");
})();
