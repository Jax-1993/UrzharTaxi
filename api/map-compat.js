/* TULPAR MAP — MapLibre compatibility layer (Full Enhanced) */
(function () {
  const ml = window.maplibregl;
  if (!ml) { 
    console.error("TULPAR MAP: MapLibre жүктелмеді"); 
    return; 
  }

  // ==========================================
  // 1. КАРТА КЛАСЫ
  // ==========================================
  class TulparMap {
    constructor(container, options = {}) {
      this._map = new ml.Map({
        container: container,
        style: "https://tiles.openfreemap.org/styles/liberty",
        center: options.center || [66.9237, 48.0196],
        zoom: options.zoom || 5,
        pitch: options.pitch || 45,
        bearing: options.bearing || 0,
        attributionControl: true,
        pitchWithRotate: true,
        dragRotate: true,
        maxZoom: 20
      });

      this._markers = new Map();
      this._passengerMarkers = new Map();
      this._routeCounter = 0;

      this._map.on('load', () => {
        this._enhanceRoads();
        this._enable3DBuildings();
      });
    }

    _enhanceRoads() {
      const style = this._map.getStyle();
      style.layers.forEach(layer => {
        if ((layer.id.includes('road') || layer.id.includes('highway')) && layer.type === 'line') {
          try {
            this._map.setPaintProperty(layer.id, 'line-width', [
              'interpolate', ['linear'], ['zoom'], 10, 1.5, 15, 4, 18, 10
            ]);
            this._map.setPaintProperty(layer.id, 'line-color', '#4a4a4a');
          } catch (e) {}
        }
      });
    }

    _enable3DBuildings() {
      const m = this._map;
      if (!m.getLayer('tulpar-3d-buildings')) {
        const buildingSource = 'openmaptiles';
        if (m.getSource(buildingSource)) {
          m.addLayer({
            id: 'tulpar-3d-buildings',
            source: buildingSource,
            'source-layer': 'building',
            type: 'fill-extrusion',
            minzoom: 14,
            paint: {
              'fill-extrusion-color': '#b0b0b0',
              'fill-extrusion-height': ['get', 'render_height'],
              'fill-extrusion-base': ['get', 'render_min_height'],
              'fill-extrusion-opacity': 0.7,
              'fill-extrusion-vertical-gradient': true
            }
          });
        }
      }
    }

    // --- Негізгі әдістер ---
    getMap() { return this._map; }
    getCenter() { const c = this._map.getCenter(); return [c.lng, c.lat]; }
    setCenter(coords) { this._map.setCenter(coords); return this; }
    setZoom(value) { this._map.setZoom(value); return this; }
    getZoom() { return this._map.getZoom(); }
    setPadding(value) { this._map.setPadding(value); return this; }
    on(event, callback) { this._map.on(event, callback); return this; }
    off(event, callback) { this._map.off(event, callback); return this; }
    emit(event) { this._map.fire(event); }
    
    fitBounds(bounds) {
      // bounds форматы: { southWest: [lng, lat], northEast: [lng, lat], padding: {} }
      if (bounds.southWest && bounds.northEast) {
        this._map.fitBounds([bounds.southWest, bounds.northEast], { 
          padding: bounds.padding || 40 
        });
      } else {
        this._map.fitBounds(bounds, { padding: 40 });
      }
      return this;
    }

    // --- Маршрутты тазалау ---
    clearRoutes() {
      const style = this._map.getStyle();
      if (style && style.layers) {
        style.layers.forEach(layer => {
          if (layer.id.startsWith('tulpar-route-')) {
            if (this._map.getLayer(layer.id)) this._map.removeLayer(layer.id);
            const sourceId = layer.source;
            if (this._map.getSource(sourceId)) this._map.removeSource(sourceId);
          }
        });
      }
    }

    // --- Барлығын тазалау ---
    clear() {
      document.querySelectorAll('.maplibregl-marker').forEach(m => m.remove());
      this._markers.clear();
      this._passengerMarkers.clear();
      this.clearRoutes();
    }
  }

  // ==========================================
  // 2. МАРКЕР КЛАСЫ (MapLibre HtmlMarker)
  // ==========================================
  class TulparMarker {
    constructor(map, options) {
      this.map = map;
      this.element = document.createElement("div");
      
      if (options.html) {
        this.element.innerHTML = options.html;
      } else {
        this.element.style.width = '24px';
        this.element.style.height = '24px';
        this.element.style.backgroundColor = '#3b82f6';
        this.element.style.borderRadius = '50%';
        this.element.style.border = '2px solid white';
      }

      // Anchor логикасын түзету
      let anchor = 'bottom';
      if (options.anchor) {
        if (Array.isArray(options.anchor)) anchor = 'bottom'; // MapLibre-де массив қабылдамайды
        else anchor = options.anchor;
      }

      this.marker = new ml.Marker({
        element: this.element,
        anchor: anchor
      })
      .setLngLat(options.coordinates) // [lng, lat]
      .addTo(map.getMap());
    }

    setCoordinates(coords) { 
      this.marker.setLngLat(coords); 
      return this; 
    }

    destroy() { 
      this.marker.remove(); 
    }
  }

  // ==========================================
  // 3. СЫЗЫҚ (МАРШРУТ) КЛАСЫ
  // ==========================================
  let lineCounter = 0;
  class TulparPolyline {
    constructor(map, options) {
      this.map = map;
      this.id = "tulpar-route-" + (++lineCounter);
      this.sourceId = this.id + "-source";
      this.coordinates = options.coordinates;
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
            geometry: { type: "LineString", coordinates: this.coordinates }
          }
        });

        m.addLayer({
          id: this.id,
          type: "line",
          source: this.sourceId,
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": this.color,
            "line-width": this.width,
            "line-opacity": this.opacity
          }
        });
      };

      if (m.isStyleLoaded()) draw();
      else m.once("load", draw);
    }

    setColor(color) {
      this.color = color;
      if (this.map.getMap().getLayer(this.id)) {
        this.map.getMap().setPaintProperty(this.id, "line-color", color);
      }
      return this;
    }

    destroy() {
      const m = this.map.getMap();
      if (m.getLayer(this.id)) m.removeLayer(this.id);
      if (m.getSource(this.sourceId)) m.removeSource(this.sourceId);
    }
  }

  // ==========================================
  // ЭКСПОРТ
  // ==========================================
  window.mapgl = {
    Map: TulparMap,
    HtmlMarker: TulparMarker,
    Polyline: TulparPolyline
  };

  console.log("🐎 TULPAR MAP (MapLibre Full) дайын");
})();
