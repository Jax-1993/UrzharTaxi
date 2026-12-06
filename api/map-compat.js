
/* =====================================================
   TULPAR MAP — 3D KAZAKHSTAN MAP
   MapLibre + OpenFreeMap + Optional Satellite
   GPS + OSRM + Supabase Realtime
===================================================== */

(function () {
  'use strict';

  const ml = window.maplibregl;

  if (!ml) {
    console.error('TULPAR MAP: MapLibre жүктелмеді');
    return;
  }

  class TulparMap {
    constructor(container, options = {}) {

      this._map = new ml.Map({
        container: container,
        style: options.style ||
          'https://tiles.openfreemap.org/styles/liberty',

        center: options.center || [66.9237, 48.0196],
        zoom: options.zoom ?? 5,
        pitch: options.pitch ?? 55,
        bearing: options.bearing ?? -15,

        attributionControl: true,
        pitchWithRotate: true,
        dragRotate: true,
        maxZoom: 20,
        minZoom: 2
      });

      this._markers = new Map();
      this._passengerMarkers = new Map();

      this._routeCounter = 0;
      this._routeIds = [];

      this._animationFrame = null;
      this._routeData = null;
      this._realtimeChannel = null;
      this._supabase = null;

      this._satelliteEnabled = options.satellite === true;

      this._map.on('load', () => {
        this._enable3DBuildings();
        this._enhanceRoads();
        this._enhanceLabels();
        this._setupBuildingClicks();

        if (this._satelliteEnabled) {
          this._enableSatelliteView();
        }

        console.log('🐎 TULPAR 3D MAP дайын');
      });

      this._map.on('error', e => {
        console.warn('TULPAR MAP:', e.error || e);
      });
    }

    // ==========================================
    // 1. СПУТНИКТІК КАРТА
    // ==========================================

    _enableSatelliteView() {
      const m = this._map;

      if (!m.isStyleLoaded()) return;

      if (!m.getSource('satellite-source')) {
        m.addSource('satellite-source', {
          type: 'raster',
          tiles: [
            'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'
          ],
          tileSize: 256,
          attribution: '© Esri, Maxar, Earthstar Geographics'
        });
      }

      if (!m.getLayer('satellite-layer')) {
        const layers = m.getStyle().layers || [];

        // Спутникті жолдар мен атаулардың астына орналастыру
        const insertBefore = layers.find(layer =>
          layer.type === 'line' ||
          layer.type === 'symbol'
        );

        m.addLayer({
          id: 'satellite-layer',
          type: 'raster',
          source: 'satellite-source',
          paint: {
            'raster-opacity': 1,
            'raster-fade-duration': 300
          }
        }, insertBefore ? insertBefore.id : undefined);
      }

      this._satelliteEnabled = true;
      console.log('🛰️ TULPAR спутник режимі қосылды');
    }

    toggleSatellite(enabled) {
      if (enabled) {
        this._enableSatelliteView();
      } else {
        if (this._map.getLayer('satellite-layer')) {
          this._map.removeLayer('satellite-layer');
        }

        this._satelliteEnabled = false;
      }

      return this;
    }

    // ==========================================
    // 2. 3D ҒИМАРАТТАР
    // ==========================================

    _enable3DBuildings() {
      const m = this._map;

      if (m.getLayer('tulpar-3d-buildings')) return;

      const style = m.getStyle();

      if (!style || !style.layers) return;

      const sourceId = 'openmaptiles';

      if (!m.getSource(sourceId)) {
        console.warn('3D ғимараттар көзі табылмады');
        return;
      }

      const firstSymbol = style.layers.find(
        layer => layer.type === 'symbol'
      );

      try {
        m.addLayer({
          id: 'tulpar-3d-buildings',
          source: sourceId,
          'source-layer': 'building',
          type: 'fill-extrusion',
          minzoom: 13,

          filter: [
            'any',
            ['has', 'render_height'],
            ['has', 'height']
          ],

          paint: {
            'fill-extrusion-color': [
              'interpolate',
              ['linear'],
              ['coalesce', ['get', 'render_height'], ['get', 'height'], 0],
              0, '#e8e8e8',
              30, '#c7d3df',
              100, '#aebdcb'
            ],

            'fill-extrusion-height': [
              'to-number',
              ['coalesce', ['get', 'render_height'], ['get', 'height'], 0]
            ],

            'fill-extrusion-base': [
              'to-number',
              ['coalesce', ['get', 'render_min_height'], ['get', 'min_height'], 0]
            ],

            'fill-extrusion-opacity': 0.95,
            'fill-extrusion-vertical-gradient': true
          }

        }, firstSymbol ? firstSymbol.id : undefined);

        console.log('🏙️ 3D ғимараттар қосылды');

      } catch (error) {
        console.warn('3D ғимарат қатесі:', error);
      }
    }

    // ==========================================
    // 3. ЖОЛДАРДЫ ЖАҚСАРТУ
    // ==========================================

    _enhanceRoads() {
      const m = this._map;
      const layers = m.getStyle().layers || [];

      layers.forEach(layer => {

        const id = layer.id.toLowerCase();

        if (
          layer.type === 'line' &&
          (id.includes('road') ||
           id.includes('highway') ||
           id.includes('transport'))
        ) {
          try {
            m.setPaintProperty(
              layer.id,
              'line-width',
              [
                'interpolate',
                ['linear'],
                ['zoom'],
                5, 0.5,
                10, 1.5,
                15, 4,
                18, 9
              ]
            );
          } catch (e) {}
        }
      });
    }

    // ==========================================
    // 4. КӨШЕ АТАУЛАРЫ
    // ==========================================

    _enhanceLabels() {
      const m = this._map;
      const layers = m.getStyle().layers || [];

      layers.forEach(layer => {

        const id = layer.id.toLowerCase();

        if (
          layer.type !== 'symbol' ||
          !layer.layout ||
          !layer.layout['text-field']
        ) return;

        if (
          id.includes('road') ||
          id.includes('street') ||
          id.includes('highway')
        ) {
          try {
            m.setPaintProperty(
              layer.id,
              'text-color',
              '#ffffff'
            );

            m.setPaintProperty(
              layer.id,
              'text-halo-color',
              '#222222'
            );

            m.setPaintProperty(
              layer.id,
              'text-halo-width',
              1.5
            );
          } catch (e) {}
        }
      });
    }

    // ==========================================
    // 5. ҒИМАРАТТАРДЫ БАСУ
    // ==========================================

    _setupBuildingClicks() {
      const m = this._map;
      const layerId = 'tulpar-3d-buildings';

      if (!m.getLayer(layerId)) return;

      m.on('mouseenter', layerId, () => {
        m.getCanvas().style.cursor = 'pointer';
      });

      m.on('mouseleave', layerId, () => {
        m.getCanvas().style.cursor = '';
      });

      m.on('click', layerId, e => {

        if (!e.features || !e.features.length) return;

        const properties = e.features[0].properties || {};
        const name = properties.name || 'Ғимарат';

        const content = document.createElement('div');
        content.textContent = name;

        new ml.Popup({ offset: 15 })
          .setLngLat(e.lngLat)
          .setDOMContent(content)
          .addTo(m);
      });
    }

    // ==========================================
    // 6. НЕГІЗГІ КАРТА ӘДІСТЕРІ
    // ==========================================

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

    fitBounds(bounds) {
      if (bounds.southWest && bounds.northEast) {
        this._map.fitBounds(
          [bounds.southWest, bounds.northEast],
          { padding: bounds.padding || 40 }
        );
      } else {
        this._map.fitBounds(bounds, { padding: 40 });
      }

      return this;
    }

    setMode(mode) {
      if (mode === '3d') {
        this._map.easeTo({
          pitch: 60,
          bearing: -20,
          duration: 1000
        });
      } else {
        this._map.easeTo({
          pitch: 0,
          bearing: 0,
          duration: 1000
        });
      }

      return this;
    }

    // ==========================================
    // 7. ЖОЛАУШЫ МАРКЕРІ
    // ==========================================

    addPassengerMarker(passengerId, coords) {

      if (this._passengerMarkers.has(passengerId)) {
        const existing = this._passengerMarkers.get(passengerId);
        existing.setLngLat(coords);
        return existing;
      }

      const svg = `
        <svg width="36" height="36" viewBox="0 0 24 24"
          xmlns="http://www.w3.org/2000/svg">
          <circle cx="12" cy="12" r="10"
            fill="#3B82F6" stroke="white" stroke-width="2"/>
          <circle cx="12" cy="8" r="3" fill="white"/>
          <path d="M7 18C7 15 9.5 13 12 13
            C14.5 13 17 15 17 18"
            stroke="white" stroke-width="2"
            fill="none" stroke-linecap="round"/>
        </svg>`;

      const el = document.createElement('div');
      el.innerHTML = svg;
      el.style.width = '36px';
      el.style.height = '36px';
      el.style.filter = 'drop-shadow(0 2px 4px rgba(0,0,0,.3))';

      const marker = new ml.Marker({
        element: el,
        anchor: 'bottom'
      })
        .setLngLat(coords)
        .addTo(this._map);

      this._passengerMarkers.set(passengerId, marker);

      return marker;
    }

    removePassengerMarker(passengerId) {
      const marker = this._passengerMarkers.get(passengerId);

      if (marker) {
        marker.remove();
        this._passengerMarkers.delete(passengerId);
      }
    }

    // ==========================================
    // 8. OSRM МАРШРУТЫ
    // ==========================================

    async drawRoute(fromCoords, toCoords, options = {}) {

      const url =
        `https://router.project-osrm.org/route/v1/driving/` +
        `${fromCoords[0]},${fromCoords[1]};` +
        `${toCoords[0]},${toCoords[1]}` +
        `?overview=full&geometries=geojson`;

      try {
        const response = await fetch(url);

        if (!response.ok) {
          throw new Error('Маршрут сервері жауап бермеді');
        }

        const data = await response.json();

        if (
          data.code !== 'Ok' ||
          !data.routes ||
          !data.routes.length
        ) {
          throw new Error('Маршрут табылмады');
        }

        const route = data.routes[0];
        const coordinates = route.geometry.coordinates;

        const distance = (route.distance / 1000).toFixed(1);
        const duration = Math.round(route.duration / 60);

        this.clearRoutes();

        this._drawRouteLine(coordinates, options);

        this._routeData = {
          coordinates,
          distance,
          duration
        };

        const bounds = coordinates.reduce(
          (acc, c) => {
            acc[0][0] = Math.min(acc[0][0], c[0]);
            acc[0][1] = Math.min(acc[0][1], c[1]);
            acc[1][0] = Math.max(acc[1][0], c[0]);
            acc[1][1] = Math.max(acc[1][1], c[1]);

            return acc;
          },
          [[Infinity, Infinity], [-Infinity, -Infinity]]
        );

        this._map.fitBounds(bounds, {
          padding: 80,
          duration: 1000
        });

        return {
          coordinates,
          distance,
          duration
        };

      } catch (error) {
        console.error('TULPAR маршрут қатесі:', error);
        return null;
      }
    }

    _drawRouteLine(coordinates, options = {}) {

      const routeId = `tulpar-route-${++this._routeCounter}`;
      const sourceId = `${routeId}-source`;
      const outlineId = `${routeId}-outline`;

      const draw = () => {

        const m = this._map;

        if (!m.isStyleLoaded()) {
          m.once('idle', draw);
          return;
        }

        m.addSource(sourceId, {
          type: 'geojson',
          data: {
            type: 'Feature',
            properties: {},
            geometry: {
              type: 'LineString',
              coordinates
            }
          }
        });

        m.addLayer({
          id: outlineId,
          type: 'line',
          source: sourceId,
          layout: {
            'line-cap': 'round',
            'line-join': 'round'
          },
          paint: {
            'line-color': '#ffffff',
            'line-width': (options.width || 6) + 4,
            'line-opacity': 0.8
          }
        });

        m.addLayer({
          id: routeId,
          type: 'line',
          source: sourceId,
          layout: {
            'line-cap': 'round',
            'line-join': 'round'
          },
          paint: {
            'line-color': options.color || '#3B82F6',
            'line-width': options.width || 6,
            'line-opacity': 1
          }
        });

        this._routeIds.push({
          routeId,
          outlineId,
          sourceId
        });
      };

      if (this._map.isStyleLoaded()) {
        draw();
      } else {
        this._map.once('idle', draw);
      }
    }

    clearRoutes() {

      this._routeIds.forEach(route => {

        if (this._map.getLayer(route.routeId)) {
          this._map.removeLayer(route.routeId);
        }

        if (this._map.getLayer(route.outlineId)) {
          this._map.removeLayer(route.outlineId);
        }

        if (this._map.getSource(route.sourceId)) {
          this._map.removeSource(route.sourceId);
        }
      });

      this._routeIds = [];
      this._routeData = null;
    }

    // ==========================================
    // 9. ЖҮРГІЗУШІНІ МАРШРУТПЕН ҚОЗҒАЛТУ
    // ==========================================

    animateDriverAlongRoute(
      driverId,
      speedKmh = 40,
      onUpdate = null,
      onComplete = null
    ) {

      if (!this._routeData || !this._routeData.coordinates) {
        console.error('Маршрут деректері жоқ');
        return;
      }

      this.stopAnimation();

      const coordinates = this._routeData.coordinates;

      if (coordinates.length < 2) return;

      const marker =
        this._markers.get(driverId) ||
        this.addDriverMarker(driverId, coordinates[0]);

      const speedMs = (speedKmh * 1000) / 3600;

      let lastTime = performance.now();
      let currentIndex = 0;
      let progress = 0;

      const getDistance = (a, b) => {

        const R = 6371000;
        const lat1 = a[1] * Math.PI / 180;
        const lat2 = b[1] * Math.PI / 180;

        const dLat = (b[1] - a[1]) * Math.PI / 180;
        const dLng = (b[0] - a[0]) * Math.PI / 180;

        const h =
          Math.sin(dLat / 2) ** 2 +
          Math.cos(lat1) * Math.cos(lat2) *
          Math.sin(dLng / 2) ** 2;

        return R * 2 * Math.atan2(
          Math.sqrt(h),
          Math.sqrt(1 - h)
        );
      };

      const interpolate = (a, b, t) => [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t
      ];

      const animate = time => {

        const deltaTime = Math.min(
          (time - lastTime) / 1000,
          0.5
        );

        lastTime = time;

        let distanceToMove = speedMs * deltaTime;

        while (
          distanceToMove > 0 &&
          currentIndex < coordinates.length - 1
        ) {

          const a = coordinates[currentIndex];
          const b = coordinates[currentIndex + 1];

          const segmentDistance = getDistance(a, b);

          if (segmentDistance <= 0) {
            currentIndex++;
            progress = 0;
            continue;
          }

          const remaining =
            segmentDistance * (1 - progress);

          if (distanceToMove < remaining) {
            progress += distanceToMove / segmentDistance;
            distanceToMove = 0;
          } else {
            distanceToMove -= remaining;
            currentIndex++;
            progress = 0;
          }
        }

        if (currentIndex >= coordinates.length - 1) {

          const finalCoords = coordinates[coordinates.length - 1];

          marker.setLngLat(finalCoords);

          if (onUpdate) onUpdate(finalCoords, 100);
          if (onComplete) onComplete();

          this._animationFrame = null;
          return;
        }

        const currentCoords = interpolate(
          coordinates[currentIndex],
          coordinates[currentIndex + 1],
          progress
        );

        marker.setLngLat(currentCoords);

        const percentage =
          (currentIndex / (coordinates.length - 1)) * 100;

        if (onUpdate) {
          onUpdate(currentCoords, percentage);
        }

        this._animationFrame = requestAnimationFrame(animate);
      };

      this._animationFrame = requestAnimationFrame(animate);
    }

    stopAnimation() {

      if (this._animationFrame) {
        cancelAnimationFrame(this._animationFrame);
        this._animationFrame = null;
      }
    }

    // ==========================================
    // 10. ЖҮРГІЗУШІ МАРКЕРІ
    // ==========================================

    addDriverMarker(driverId, coords) {

      if (this._markers.has(driverId)) {
        const existing = this._markers.get(driverId);
        existing.setLngLat(coords);
        return existing;
      }

      const svg = `
        <svg width="44" height="44" viewBox="0 0 24 24"
          xmlns="http://www.w3.org/2000/svg">
          <path d="M5 11L6.5 6.5C6.7 5.9 7.3 5.5
            8 5.5H16C16.7 5.5 17.3 5.9 17.5 6.5L19 11"
            stroke="#1F2937" stroke-width="2"
            fill="none" stroke-linecap="round"/>
          <rect x="2" y="11" width="20" height="8"
            rx="2" fill="#FBBF24" stroke="#1F2937"
            stroke-width="2"/>
          <circle cx="7" cy="19" r="2" fill="#1F2937"/>
          <circle cx="17" cy="19" r="2" fill="#1F2937"/>
        </svg>`;

      const el = document.createElement('div');

      el.innerHTML = svg;
      el.style.width = '44px';
      el.style.height = '44px';
      el.style.filter =
        'drop-shadow(0 4px 6px rgba(0,0,0,.3))';

      const marker = new ml.Marker({
        element: el,
        anchor: 'bottom'
      })
        .setLngLat(coords)
        .addTo(this._map);

      this._markers.set(driverId, marker);

      return marker;
    }

    // ==========================================
    // 11. SUPABASE REALTIME
    // ==========================================

    async startRealtimeTracking(
      supabaseUrl,
      supabaseKey,
      driverId
    ) {

      try {

        const { createClient } = await import(
          'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm'
        );

        this._supabase = createClient(
          supabaseUrl,
          supabaseKey
        );

        this.stopRealtimeTracking();

        this._realtimeChannel = this._supabase
          .channel(`driver-location-${driverId}`)

          .on(
            'postgres_changes',
            {
              event: 'UPDATE',
              schema: 'public',
              table: 'drivers',
              filter: `id=eq.${driverId}`
            },

            payload => {

              const { lat, lng } = payload.new;

              if (
                lat !== null &&
                lng !== null &&
                Number.isFinite(Number(lat)) &&
                Number.isFinite(Number(lng))
              ) {
                this._updateDriverPosition(
                  driverId,
                  [Number(lng), Number(lat)]
                );
              }
            }
          )

          .subscribe();

        return true;

      } catch (error) {

        console.error('Supabase tracking қатесі:', error);
        return false;
      }
    }

    _updateDriverPosition(driverId, coords) {

      const marker = this._markers.get(driverId);

      if (marker) {
        marker.setLngLat(coords);
      } else {
        this.addDriverMarker(driverId, coords);
      }
    }

    stopRealtimeTracking() {

      if (this._realtimeChannel && this._supabase) {

        this._supabase.removeChannel(
          this._realtimeChannel
        );

        this._realtimeChannel = null;
      }
    }

    // ==========================================
    // 12. ТАЗАЛАУ
    // ==========================================

    clear() {

      this.stopAnimation();
      this.stopRealtimeTracking();
      this.clearRoutes();

      this._markers.forEach(marker => marker.remove());
      this._passengerMarkers.forEach(marker => marker.remove());

      this._markers.clear();
      this._passengerMarkers.clear();
    }

    // ==========================================
    // 13. КАРТАНЫ ЖАБУ
    // ==========================================

    remove() {
      this.clear();
      this._map.remove();
    }
  }

  // ==========================================
  // TULPAR MAP EXPORT
  // ==========================================

  window.mapgl = {
    Map: TulparMap
  };

  console.log(
    '🐎 TULPAR MAP: 3D + GPS + ROUTE + SATELLITE дайын'
  );

})();
