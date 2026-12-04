/* TULPAR MAP — MapLibre compatibility layer */
(function () {
  const ml = window.maplibregl;

  if (!ml) {
    console.error("TULPAR MAP: MapLibre жүктелмеді");
    return;
  }

  // --- Карта класы ---
  class TulparMap {
    constructor(container, options = {}) {
      this._map = new ml.Map({
        container: container,
        style: "https://tiles.openfreemap.org/styles/liberty", // Ашық стиль
        center: options.center || [66.9237, 48.0196], // Қазақстан орталығы
        zoom: options.zoom || 5,
        attributionControl: true,
        pitchWithRotate: true,
        dragRotate: true,
        maxZoom: 20
      });

      // Карта жүктелгенде орындалатын оқиға
      this._map.on('load', () => {
        console.log("Карта жүктелді");
      });
    }

    getMap() {
      return this._map;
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

    off(event, callback) {
      this._map.off(event, callback);
      return this;
    }

    emit(event) {
      this._map.fire(event);
    }

    // Координаталар бойынша картаны орнату
    fitBounds(bounds) {
      // bounds = [[swLng, swLat], [neLng, neLat]]
      this._map.fitBounds(bounds, { padding: 40 });
      return this;
    }

    // Картаны тазалау (барлық маркерлер мен сызықтарды өшіру)
    clear() {
      // Маркерлерді өшіру
      const markers = document.querySelectorAll('.maplibregl-marker');
      markers.forEach(m => m.remove());
      
      // Сызықтарды өшіру
      const layers = this._map.getStyle().layers;
      layers.forEach(layer => {
        if (layer.id.startsWith('tulpar-route-')) {
          if (this._map.getLayer(layer.id)) this._map.removeLayer(layer.id);
          const sourceId = layer.source;
          if (this._map.getSource(sourceId)) this._map.removeSource(sourceId);
        }
      });
    }
  }

  // --- Маркер класы ---
  class TulparMarker {
    constructor(map, options) {
      this.map = map;
      this.element = document.createElement("div");
      
      // HTML мазмұнын қою
      if (options.html) {
        this.element.innerHTML = options.html;
      } else {
        // Әдепкі маркер (егер HTML берілмесе)
        this.element.style.width = '24px';
        this.element.style.height = '24px';
        this.element.style.backgroundColor = '#3b82f6';
        this.element.style.borderRadius = '50%';
        this.element.style.border = '2px solid white';
        this.element.style.boxShadow = '0 2px 6px rgba(0,0,0,0.3)';
      }

      if (options.zIndex) {
        this.element.style.zIndex = options.zIndex;
      }

      // MapLibre маркерін құру
      this.marker = new ml.Marker({
        element: this.element,
        anchor: "bottom"
      })
      .setLngLat(options.coordinates) // [lng, lat] формат
      .addTo(map.getMap());
    }

    // Маркердің орнын өзгерту
    setCoordinates(coords) {
      this.marker.setLngLat(coords);
      return this;
    }

    // Маркерді өшіру
    destroy() {
      this.marker.remove();
    }
  }

  // --- Сызық (маршрут) класы ---
  let lineCounter = 0;

  class TulparPolyline {
    constructor(map, options) {
      this.map = map;
      this.id = "tulpar-route-" + (++lineCounter);
      this.sourceId = this.id + "-source";
      this.coordinates = options.coordinates; // [[lng, lat], ...]
      this.width = options.width || 6;
      this.color = options.color || "#3b82f6";
      this.opacity = options.opacity || 0.95;

      this.add();
    }

    add() {
      const m = this.map.getMap();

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
            "line-opacity": this.opacity
          }
        });
      };

      // Егер стиль әлі жүктелмесе, жүктелгенше күту
      if (m.isStyleLoaded()) {
        draw();
      } else {
        m.once("load", draw);
      }
    }

    // Сызық түсін өзгерту
    setColor(color) {
      this.color = color;
      if (this.map.getMap().getLayer(this.id)) {
        this.map.getMap().setPaintProperty(this.id, "line-color", color);
      }
      return this;
    }

    // Сызықты өшіру
    destroy() {
      const m = this.map.getMap();

      if (m.getLayer(this.id)) m.removeLayer(this.id);
      if (m.getSource(this.sourceId)) m.removeSource(this.sourceId);
    }
  }

  // --- Геолокация функциясы ---
  function getUserLocation(callback) {
    if (!navigator.geolocation) {
      console.error("Геолокация қолдау көрсетілмейді");
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (position) => {
        const coords = [position.coords.longitude, position.coords.latitude];
        if (callback) callback(coords);
      },
      (error) => {
        console.error("Геолокация қатесі:", error.message);
      },
      { enableHighAccuracy: true, timeout: 5000, maximumAge: 0 }
    );
  }

  // --- Экспорт ---
  window.mapgl = {
    Map: TulparMap,
    HtmlMarker: TulparMarker,
    Polyline: TulparPolyline,
    getUserLocation: getUserLocation
  };

  console.log("🐎 TULPAR MAP дайын");
})();
