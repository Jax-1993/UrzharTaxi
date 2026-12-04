/* TULPAR MAP — Full Enhanced with Route Animation & Realtime */
(function () {
  const ml = window.maplibregl;
  if (!ml) { console.error("TULPAR MAP: MapLibre жүктелмеді"); return; }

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
      this._realtimeChannel = null;
      this._routeCounter = 0;
      this._animationFrame = null; // Маршрут анимациясы үшін
      this._routeData = null;      // Ағымдағы маршрут деректері

      this._map.on('load', () => {
        this._enhanceRoads();
        this._enable3DBuildings();
        this._setupBuildingClicks();
      });
    }

    // --- Көшелер мен 3D ғимараттар (бұрынғыдай) ---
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

    _setupBuildingClicks() {
      const m = this._map;
      const layerId = 'tulpar-3d-buildings';
      m.on('mouseenter', layerId, () => { m.getCanvas().style.cursor = 'pointer'; });
      m.on('mouseleave', layerId, () => { m.getCanvas().style.cursor = ''; });
      m.on('click', layerId, (e) => {
        if (e.features.length > 0) {
          const name = e.features[0].properties.name || 'Ғимарат';
          new ml.Popup({ offset: 15 }).setLngLat(e.lngLat).setHTML(`<strong>${name}</strong>`).addTo(m);
        }
      });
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
    fitBounds(bounds) { this._map.fitBounds(bounds, { padding: 40 }); return this; }

    setMode(mode) {
      if (mode === '3d') this._map.easeTo({ pitch: 60, bearing: -20, duration: 1000 });
      else this._map.easeTo({ pitch: 0, bearing: 0, duration: 1000 });
    }

    // ==========================================
    // ЖОЛАУШЫ МАРКЕРІ
    // ==========================================
    addPassengerMarker(passengerId, coords) {
      if (this._passengerMarkers.has(passengerId)) {
        this._passengerMarkers.get(passengerId).setLngLat(coords);
        return this._passengerMarkers.get(passengerId);
      }
      const passengerSvg = `<svg width="36" height="36" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="12" cy="12" r="10" fill="#3B82F6" stroke="white" stroke-width="2"/><circle cx="12" cy="8" r="3" fill="white"/><path d="M7 18C7 15 9.5 13 12 13C14.5 13 17 15 17 18" stroke="white" stroke-width="2" stroke-linecap="round"/></svg>`;
      const el = document.createElement('div');
      el.innerHTML = passengerSvg;
      el.style.width = '36px'; el.style.height = '36px';
      el.style.filter = 'drop-shadow(0 2px 4px rgba(0,0,0,0.3))';
      const marker = new ml.Marker({ element: el, anchor: 'bottom' }).setLngLat(coords).addTo(this._map);
      this._passengerMarkers.set(passengerId, marker);
      return marker;
    }

    removePassengerMarker(passengerId) {
      const marker = this._passengerMarkers.get(passengerId);
      if (marker) { marker.remove(); this._passengerMarkers.delete(passengerId); }
    }

    // ==========================================
    // МАРШРУТ САЛУ (OSRM)
    // ==========================================
    async drawRoute(fromCoords, toCoords, options = {}) {
      const osrmUrl = `https://router.project-osrm.org/route/v1/driving/${fromCoords[0]},${fromCoords[1]};${toCoords[0]},${toCoords[1]}?overview=full&geometries=geojson`;
      try {
        const response = await fetch(osrmUrl, { headers: { 'User-Agent': 'TulparTaxi/1.0' } });
        const data = await response.json();
        if (data.code !== 'Ok' || !data.routes || data.routes.length === 0) throw new Error('Маршрут табылмады');

        const route = data.routes[0];
        const coordinates = route.geometry.coordinates;
        const distance = (route.distance / 1000).toFixed(1);
        const duration = Math.round(route.duration / 60);

        this._drawRouteLine(coordinates, options);
        this._routeData = { coordinates, distance, duration };

        const bounds = new ml.LngLatBounds();
        coordinates.forEach(c => bounds.extend(c));
        this._map.fitBounds(bounds, { padding: 80 });
        return { coordinates, distance, duration };
      } catch (error) {
        console.error('Маршрут қатесі:', error);
        return null;
      }
    }

    _drawRouteLine(coordinates, options = {}) {
      const routeId = `tulpar-route-${++this._routeCounter}`;
      const sourceId = `${routeId}-source`;
      const draw = () => {
        const m = this._map;
        if (m.getLayer(routeId)) m.removeLayer(routeId);
        if (m.getSource(sourceId)) m.removeSource(sourceId);

        m.addSource(sourceId, {
          type: 'geojson',
          data: { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates } }
        });
        m.addLayer({
          id: routeId, type: 'line', source: sourceId,
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': options.color || '#3B82F6', 'line-width': options.width || 6, 'line-opacity': 0.9 }
        });
        m.addLayer({
          id: `${routeId}-outline`, type: 'line', source: sourceId,
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': '#ffffff', 'line-width': (options.width || 6) + 4, 'line-opacity': 0.6 }
        }, routeId);
      };
      if (this._map.isStyleLoaded()) draw();
      else this._map.once('load', draw);
    }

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
      this._routeData = null;
    }

    // ==========================================
    // МАРШРУТ БОЙЫМЕН ТЕГІС ҚОЗҒАЛЫС (Анимация)
    // ==========================================
    animateDriverAlongRoute(driverId, speedKmh = 40, onUpdate = null, onComplete = null) {
      if (!this._routeData || !this._routeData.coordinates) {
        console.error("Маршрут деректері жоқ. Алдымен drawRoute() шақырыңыз.");
        return;
      }

      // Егер бұрын анимация жүріп жатса, тоқтату
      if (this._animationFrame) cancelAnimationFrame(this._animationFrame);

      const coordinates = this._routeData.coordinates;
      const marker = this._markers.get(driverId) || this.addDriverMarker(driverId, coordinates[0]);
      
      // Жылдамдықты м/с-қа аудару
      const speedMs = (speedKmh * 1000) / 3600;
      
      // Әр кадрдағы уақытты есептеу үшін
      let lastTime = performance.now();
      let currentIndex = 0; // Қай координатадан бастадық
      let progress = 0;     // Ағымдағы сегменттегі прогресс (0-1)

      // Екі нүктенің арақашықтығын есептеу (Haversine формуласы)
      const getDistance = (c1, c2) => {
        const R = 6371e3; // Жер радиусы (м)
        const lat1 = c1[1] * Math.PI / 180;
        const lat2 = c2[1] * Math.PI / 180;
        const dLat = (c2[1] - c1[1]) * Math.PI / 180;
        const dLng = (c2[0] - c1[0]) * Math.PI / 180;
        const a = Math.sin(dLat/2)**2 + Math.cos(lat1)*Math.cos(lat2)*Math.sin(dLng/2)**2;
        return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
      };

      // Екі координата арасында интерполяция жасау
      const interpolate = (c1, c2, t) => [
        c1[0] + (c2[0] - c1[0]) * t,
        c1[1] + (c2[1] - c1[1]) * t
      ];

      const animate = (time) => {
        const deltaTime = (time - lastTime) / 1000; // секунд
        lastTime = time;

        if (deltaTime <= 0) {
          this._animationFrame = requestAnimationFrame(animate);
          return;
        }

        // Ағымдағы сегменттегі қозғалыс қашықтығы
        let distanceToMove = speedMs * deltaTime;
        
        while (distanceToMove > 0 && currentIndex < coordinates.length - 1) {
          const currentPoint = coordinates[currentIndex];
          const nextPoint = coordinates[currentIndex + 1];
          const segmentDistance = getDistance(currentPoint, nextPoint);
          const remainingInSegment = segmentDistance * (1 - progress);

          if (distanceToMove < remainingInSegment) {
            // Сегменттің ішінде қозғаламыз
            progress += distanceToMove / segmentDistance;
            distanceToMove = 0;
          } else {
            // Сегментті толық өтіп, келесіге ауысамыз
            distanceToMove -= remainingInSegment;
            currentIndex++;
            progress = 0;
          }
        }

        // Егер маршрут соңына жетсек
        if (currentIndex >= coordinates.length - 1) {
          const finalCoords = coordinates[coordinates.length - 1];
          marker.setLngLat(finalCoords);
          if (onUpdate) onUpdate(finalCoords, 100);
          if (onComplete) onComplete();
          this._animationFrame = null;
          return;
        }

        // Ағымдағы координатаны есептеп, маркерді жылжыту
        const currentPoint = coordinates[currentIndex];
        const nextPoint = coordinates[currentIndex + 1];
        const currentCoords = interpolate(currentPoint, nextPoint, progress);
        marker.setLngLat(currentCoords);

        // Жалпы прогресс (0-100%)
        const totalProgress = ((currentIndex + progress) / (coordinates.length - 1)) * 100;
        if (onUpdate) onUpdate(currentCoords, totalProgress);

        // Келесі кадрды сұрау
        this._animationFrame = requestAnimationFrame(animate);
      };

      // Анимацияны бастау
      this._animationFrame = requestAnimationFrame(animate);
      console.log(`🐎 Жүргізуші ${driverId} маршрут бойымен қозғала бастады (${speedKmh} км/сағ)`);
    }

    // Анимацияны тоқтату
    stopAnimation() {
      if (this._animationFrame) {
        cancelAnimationFrame(this._animationFrame);
        this._animationFrame = null;
      }
    }

    // ==========================================
    // ЖҮРГІЗУШІ МАРКЕРІ (бұрынғыдай)
    // ==========================================
    addDriverMarker(driverId, coords) {
      if (this._markers.has(driverId)) return this._markers.get(driverId);
      const carSvg = `<svg width="40" height="40" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M5 11L6.5 6.5C6.7 5.9 7.3 5.5 8 5.5H16C16.7 5.5 17.3 5.9 17.5 6.5L19 11" stroke="#1F2937" stroke-width="2" stroke-linecap="round"/><rect x="2" y="11" width="20" height="8" rx="2" fill="#FBBF24" stroke="#1F2937" stroke-width="2"/><circle cx="7" cy="19" r="2" fill="#1F2937"/><circle cx="17" cy="19" r="2" fill="#1F2937"/></svg>`;
      const el = document.createElement('div');
      el.innerHTML = carSvg;
      el.style.width = '40px'; el.style.height = '40px';
      el.style.filter = 'drop-shadow(0 4px 6px rgba(0,0,0,0.3))';
      const marker = new ml.Marker({ element: el, anchor: 'bottom' }).setLngLat(coords).addTo(this._map);
      this._markers.set(driverId, marker);
      return marker;
    }

    // ==========================================
    // REALTIME ТРЕКИНГ (Supabase)
    // ==========================================
    async startRealtimeTracking(supabaseUrl, supabaseKey, driverId) {
      const { createClient } = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm');
      const supabase = createClient(supabaseUrl, supabaseKey);
      this._realtimeChannel = supabase
        .channel(`driver-location-${driverId}`)
        .on('postgres_changes', {
          event: 'UPDATE', schema: 'public', table: 'drivers', filter: `id=eq.${driverId}`,
        }, (payload) => {
          const { lat, lng } = payload.new;
          if (lat && lng) this._updateDriverPosition(driverId, [lng, lat]);
        })
        .subscribe();
    }

    _updateDriverPosition(driverId, coords) {
      const marker = this._markers.get(driverId);
      if (marker) marker.setLngLat(coords);
      else this.addDriverMarker(driverId, coords);
    }

    stopRealtimeTracking() {
      if (this._realtimeChannel) {
        this._realtimeChannel.unsubscribe();
        this._realtimeChannel = null;
      }
    }

    clear() {
      document.querySelectorAll('.maplibregl-marker').forEach(m => m.remove());
      this._markers.clear();
      this._passengerMarkers.clear();
      this.clearRoutes();
      this.stopAnimation();
    }
  }

  window.mapgl = { Map: TulparMap };
  console.log("🐎 TULPAR MAP (Route Animation + Realtime) дайын");
})();
