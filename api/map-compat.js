/* TULPAR MAP — MapLibre compatibility layer (Full Enhanced with Smooth Rotation) */
(function () {
  const ml = window.maplibregl;
  if (!ml) { 
    console.error("TULPAR MAP: MapLibre жүктелмеді"); 
    return; 
  }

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
      this._animationFrame = null;
      this._routeData = null;

      this._map.on('load', () => {
        this._enableSatelliteView();
        this._enable3DBuildings();
        this._enhanceRoads();
        this._enhanceLabels();
      });
    }

    _enableSatelliteView() {
      const m = this._map;
      if (!m.getLayer('satellite-layer')) {
        m.addSource('satellite-source', {
          type: 'raster',
          tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
          tileSize: 256,
          attribution: '© Esri'
        });
        m.addLayer({
          id: 'satellite-layer', type: 'raster', source: 'satellite-source', paint: { 'raster-opacity': 1 }
        }, m.getStyle().layers[0].id);
      }
    }

    _enhanceRoads() {
      const style = this._map.getStyle();
      style.layers.forEach(layer => {
        if ((layer.id.includes('road') || layer.id.includes('highway')) && layer.type === 'line') {
          try {
            this._map.setPaintProperty(layer.id, 'line-width', ['interpolate', ['linear'], ['zoom'], 10, 1.5, 15, 4, 18, 10]);
            this._map.setPaintProperty(layer.id, 'line-color', 'rgba(255, 255, 255, 0.4)');
          } catch (e) {}
        }
      });
    }

    _enable3DBuildings() {
      const m = this._map;
      if (!m.getLayer('tulpar-3d-buildings')) {
        if (m.getSource('openmaptiles')) {
          m.addLayer({
            id: 'tulpar-3d-buildings', source: 'openmaptiles', 'source-layer': 'building',
            type: 'fill-extrusion', minzoom: 14,
            paint: {
              'fill-extrusion-color': '#e0e0e0',
              'fill-extrusion-height': ['get', 'render_height'],
              'fill-extrusion-base': ['get', 'render_min_height'],
              'fill-extrusion-opacity': 0.5,
              'fill-extrusion-vertical-gradient': true
            }
          });
        }
      }
    }

    _enhanceLabels() {
      const m = this._map;
      const style = m.getStyle();
      if (!style || !style.layers) return;
      style.layers.forEach(layer => {
        if (layer.type === 'symbol' && layer.layout && layer.layout['text-field']) {
          if (layer.id.includes('road') || layer.id.includes('street') || layer.id.includes('highway')) {
            try {
              m.setPaintProperty(layer.id, 'text-color', '#ffffff');
              m.setPaintProperty(layer.id, 'text-halo-color', '#000000');
              m.setPaintProperty(layer.id, 'text-halo-width', 1.5);
            } catch (e) {}
          }
        }
      });
    }

    getMap() { return this._map; }
    getCenter() { const c = this._map.getCenter(); return [c.lng, c.lat]; }
    setCenter(coords) { this._map.setCenter(coords); return this; }
    setZoom(value) { this._map.setZoom(value); return this; }
    getZoom() { return this._map.getZoom(); }
    setPadding(value) { this._map.setPadding(value); return this; }
    on(event, callback) { this._map.on(event, callback); return this; }
    off(event, callback) { this._map.off(event, callback); return this; }
    emit(event) { this._map.fire(event); }

    // --- Маршрут салу ---
    async drawRoute(fromCoords, toCoords, options = {}) {
      const osrmUrl = `https://router.project-osrm.org/route/v1/driving/${fromCoords[0]},${fromCoords[1]};${toCoords[0]},${toCoords[1]}?overview=full&geometries=geojson`;
      try {
        const response = await fetch(osrmUrl);
        const data = await response.json();
        if (data.code !== 'Ok' || !data.routes || data.routes.length === 0) throw new Error('Маршрут табылмады');
        
        const route = data.routes[0];
        const coordinates = route.geometry.coordinates;
        const distance = (route.distance / 1000).toFixed(1);
        const duration = Math.round(route.duration / 60);
        
        this._drawRouteLine(coordinates, options);
        this._routeData = { coordinates, distance, duration };
        
        const bounds = coordinates.reduce((acc, c) => {
          acc[0][0] = Math.min(acc[0][0], c[0]); acc[0][1] = Math.min(acc[0][1], c[1]);
          acc[1][0] = Math.max(acc[1][0], c[0]); acc[1][1] = Math.max(acc[1][1], c[1]);
          return acc;
        }, [[Infinity, Infinity], [-Infinity, -Infinity]]);
        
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
        m.addSource(sourceId, { type: 'geojson', data: { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates } } });
        m.addLayer({ id: routeId, type: 'line', source: sourceId, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': options.color || '#3B82F6', 'line-width': options.width || 6, 'line-opacity': 0.9 } });
        m.addLayer({ id: `${routeId}-outline`, type: 'line', source: sourceId, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': (options.width || 6) + 4, 'line-opacity': 0.6 } }, routeId);
      };
      if (this._map.isStyleLoaded()) draw(); else this._map.once('load', draw);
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

    // --- ★★★ МАШИНАНЫ ДҰРЫС БҰРУ ★★★ ---
    animateDriverAlongRoute(driverId, speedKmh = 40, onUpdate = null, onComplete = null) {
      if (!this._routeData || !this._routeData.coordinates) return;
      if (this._animationFrame) cancelAnimationFrame(this._animationFrame);
      
      const coordinates = this._routeData.coordinates;
      const marker = this._markers.get(driverId) || this.addDriverMarker(driverId, coordinates[0]);
      const speedMs = (speedKmh * 1000) / 3600;
      
      let lastTime = performance.now();
      let currentIndex = 0;
      let progress = 0;

      const getDistance = (c1, c2) => {
        const R = 6371e3; const lat1 = c1[1] * Math.PI / 180; const lat2 = c2[1] * Math.PI / 180;
        const dLat = (c2[1] - c1[1]) * Math.PI / 180; const dLng = (c2[0] - c1[0]) * Math.PI / 180;
        const a = Math.sin(dLat/2)**2 + Math.cos(lat1)*Math.cos(lat2)*Math.sin(dLng/2)**2;
        return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
      };
      
      const interpolate = (c1, c2, t) => [c1[0] + (c2[0] - c1[0]) * t, c1[1] + (c2[1] - c1[1]) * t];

      const animate = (time) => {
        const deltaTime = (time - lastTime) / 1000; 
        lastTime = time;
        if (deltaTime <= 0) { this._animationFrame = requestAnimationFrame(animate); return; }
        
        let distanceToMove = speedMs * deltaTime;
        while (distanceToMove > 0 && currentIndex < coordinates.length - 1) {
          const currentPoint = coordinates[currentIndex]; const nextPoint = coordinates[currentIndex + 1];
          const segmentDistance = getDistance(currentPoint, nextPoint); const remainingInSegment = segmentDistance * (1 - progress);
          if (distanceToMove < remainingInSegment) { progress += distanceToMove / segmentDistance; distanceToMove = 0; }
          else { distanceToMove -= remainingInSegment; currentIndex++; progress = 0; }
        }
        
        if (currentIndex >= coordinates.length - 1) {
          const finalCoords = coordinates[coordinates.length - 1];
          marker.setLngLat(finalCoords);
          if (onUpdate) onUpdate(finalCoords, 100);
          if (onComplete) onComplete();
          this._animationFrame = null; return;
        }
        
        const currentPoint = coordinates[currentIndex]; const nextPoint = coordinates[currentIndex + 1];
        const currentCoords = interpolate(currentPoint, nextPoint, progress);
        marker.setLngLat(currentCoords);

        // БҰРУ ЛОГИКАСЫ
        const imgEl = document.getElementById(`driver-car-img-${driverId}`);
        if (imgEl) {
            const dx = nextPoint[0] - currentPoint[0];
            const dy = nextPoint[1] - currentPoint[1];
            let routeAngle = Math.atan2(dy, dx) * 180 / Math.PI;
            const mapBearing = this._map.getBearing();
            const finalAngle = routeAngle - mapBearing + 90; 
            imgEl.style.transform = `rotate(${finalAngle}deg)`;
        }

        const totalProgress = ((currentIndex + progress) / (coordinates.length - 1)) * 100;
        if (onUpdate) onUpdate(currentCoords, totalProgress);
        this._animationFrame = requestAnimationFrame(animate);
      };
      this._animationFrame = requestAnimationFrame(animate);
    }

    stopAnimation() { if (this._animationFrame) { cancelAnimationFrame(this._animationFrame); this._animationFrame = null; } }

    // --- Маркерлер ---
    addDriverMarker(driverId, coords) {
      if (this._markers.has(driverId)) return this._markers.get(driverId);
      const carSvg = `<svg width="40" height="40" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M5 11L6.5 6.5C6.7 5.9 7.3 5.5 8 5.5H16C16.7 5.5 17.3 5.9 17.5 6.5L19 11" stroke="#1F2937" stroke-width="2" stroke-linecap="round"/><rect x="2" y="11" width="20" height="8" rx="2" fill="#FBBF24" stroke="#1F2937" stroke-width="2"/><circle cx="7" cy="19" r="2" fill="#1F2937"/><circle cx="17" cy="19" r="2" fill="#1F2937"/></svg>`;
      const el = document.createElement('div');
      el.innerHTML = `<div id="driver-car-img-${driverId}" style="width: 40px; height: 40px; transition: transform 0.2s linear;">${carSvg}</div>`;
      el.style.filter = 'drop-shadow(0 4px 6px rgba(0,0,0,0.3))';
      const marker = new ml.Marker({ element: el, anchor: 'bottom' }).setLngLat(coords).addTo(this._map);
      this._markers.set(driverId, marker);
      return marker;
    }

    addPassengerMarker(passengerId, coords) {
      if (this._passengerMarkers.has(passengerId)) {
        this._passengerMarkers.get(passengerId).setLngLat(coords);
        return this._passengerMarkers.get(passengerId);
      }
      const pSvg = `<svg width="36" height="36" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="12" cy="12" r="10" fill="#3B82F6" stroke="white" stroke-width="2"/><circle cx="12" cy="8" r="3" fill="white"/><path d="M7 18C7 15 9.5 13 12 13C14.5 13 17 15 17 18" stroke="white" stroke-width="2" stroke-linecap="round"/></svg>`;
      const el = document.createElement('div');
      el.innerHTML = pSvg;
      el.style.filter = 'drop-shadow(0 2px 4px rgba(0,0,0,0.3))';
      const marker = new ml.Marker({ element: el, anchor: 'bottom' }).setLngLat(coords).addTo(this._map);
      this._passengerMarkers.set(passengerId, marker);
      return marker;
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
  console.log("🐎 TULPAR MAP дайын");
})();
