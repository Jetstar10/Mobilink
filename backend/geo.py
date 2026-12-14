"""Small geodesy helpers (WGS84 lat/lng in degrees, distances in metres)."""
import math

EARTH_RADIUS_M = 6_371_000


def haversine_m(a, b) -> float:
    lat1, lng1 = math.radians(a[0]), math.radians(a[1])
    lat2, lng2 = math.radians(b[0]), math.radians(b[1])
    d_lat, d_lng = lat2 - lat1, lng2 - lng1
    h = math.sin(d_lat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(d_lng / 2) ** 2
    return 2 * EARTH_RADIUS_M * math.asin(math.sqrt(h))


def bearing_deg(a, b) -> float:
    lat1, lat2 = math.radians(a[0]), math.radians(b[0])
    d_lng = math.radians(b[1] - a[1])
    y = math.sin(d_lng) * math.cos(lat2)
    x = math.cos(lat1) * math.sin(lat2) - math.sin(lat1) * math.cos(lat2) * math.cos(d_lng)
    return (math.degrees(math.atan2(y, x)) + 360) % 360


def _local_xy(origin, point):
    scale = math.cos(math.radians(origin[0]))
    return ((point[1] - origin[1]) * 111_320 * scale, (point[0] - origin[0]) * 110_540)


def point_to_polyline_m(point, polyline) -> float:
    """Shortest distance from a point to a polyline (local planar approximation)."""
    if not polyline:
        return math.inf
    if len(polyline) == 1:
        return haversine_m(point, polyline[0])
    px, py = 0.0, 0.0
    best = math.inf
    for start, end in zip(polyline, polyline[1:]):
        ax, ay = _local_xy(point, start)
        bx, by = _local_xy(point, end)
        dx, dy = bx - ax, by - ay
        length_sq = dx * dx + dy * dy
        t = 0.0 if length_sq == 0 else max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / length_sq))
        cx, cy = ax + t * dx, ay + t * dy
        best = min(best, math.hypot(cx - px, cy - py))
    return best


def polyline_length_m(polyline) -> float:
    return sum(haversine_m(a, b) for a, b in zip(polyline, polyline[1:]))


def cumulative_lengths(polyline):
    total = [0.0]
    for a, b in zip(polyline, polyline[1:]):
        total.append(total[-1] + haversine_m(a, b))
    return total


def interpolate(polyline, cumulative, distance):
    """Point and heading at `distance` metres along a polyline."""
    if distance <= 0:
        return list(polyline[0]), bearing_deg(polyline[0], polyline[1]) if len(polyline) > 1 else 0.0
    if distance >= cumulative[-1]:
        return list(polyline[-1]), bearing_deg(polyline[-2], polyline[-1]) if len(polyline) > 1 else 0.0
    low, high = 0, len(cumulative) - 1
    while high - low > 1:
        mid = (low + high) // 2
        if cumulative[mid] <= distance:
            low = mid
        else:
            high = mid
    segment = cumulative[high] - cumulative[low] or 1.0
    t = (distance - cumulative[low]) / segment
    a, b = polyline[low], polyline[high]
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], bearing_deg(a, b)


def project_onto_polyline(point, polyline, cumulative):
    """Distance along the polyline of the closest point to `point`."""
    best_distance, best_along = math.inf, 0.0
    for index, (start, end) in enumerate(zip(polyline, polyline[1:])):
        ax, ay = _local_xy(point, start)
        bx, by = _local_xy(point, end)
        dx, dy = bx - ax, by - ay
        length_sq = dx * dx + dy * dy
        t = 0.0 if length_sq == 0 else max(0.0, min(1.0, (-ax * dx - ay * dy) / length_sq))
        cx, cy = ax + t * dx, ay + t * dy
        gap = math.hypot(cx, cy)
        if gap < best_distance:
            best_distance = gap
            best_along = cumulative[index] + t * (cumulative[index + 1] - cumulative[index])
    return best_along


def decode_polyline(encoded: str, precision: int = 5):
    """Decode a Google encoded polyline into [[lat, lng], ...]."""
    coordinates, index, lat, lng = [], 0, 0, 0
    factor = 10 ** precision
    while index < len(encoded):
        for axis in (0, 1):
            shift, result = 0, 0
            while True:
                byte = ord(encoded[index]) - 63
                index += 1
                result |= (byte & 0x1F) << shift
                shift += 5
                if byte < 0x20:
                    break
            delta = ~(result >> 1) if result & 1 else result >> 1
            if axis == 0:
                lat += delta
            else:
                lng += delta
        coordinates.append([lat / factor, lng / factor])
    return coordinates
