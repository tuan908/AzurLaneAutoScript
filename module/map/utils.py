import numpy as np
from scipy.optimize import linear_sum_assignment

from module.base.utils import node2location
from module.map_detection.grid_info import GridInfo


def location_ensure(location):
    """
    Args:
        location: Grid.

    Returns:
        tuple(int): Location, such as (4, 3)
    """
    if hasattr(location, 'location'):
        return location.location
    elif isinstance(location, str):
        return node2location(location)
    else:
        return location


def camera_1d(shape, sight):
    start, step = abs(sight[0]), sight[1] - sight[0] + 1
    if shape <= start:
        out = shape // 2
    else:
        out = list(range(start, 26, step))
        out.append(shape - sight[1])
        out = [x for x in set(out) if x <= shape - sight[1]]
    return out


def camera_2d(area, sight):
    """
    Args:
        area (tuple[int]): Active area on map. (upper_left_x, upper_left_y, bottom_right_x, bottom_right_y).
                           For example: If map shape is I9, but row 1, row 9, line A and line I is empty,
                           area is (1, 1, 8, 8)
        sight (tuple[int]): Camera sight. (upper_left_x, upper_left_y, bottom_right_x, bottom_right_y).

    Returns:
        list[tuple]: List of camera location.
    """
    x = camera_1d(shape=area[2] - area[0], sight=[sight[0], sight[2]])
    y = camera_1d(shape=area[3] - area[1], sight=[sight[1], sight[3]])
    out = np.array(np.meshgrid(x, y)).T.reshape(-1, 2) + area[:2]
    return [tuple(c) for c in out]


def get_map_active_area(grids):
    """
    Args:
        grids (dict): Key: tuple, location, Value: GridInfo or object with __str__ method.

    Returns:
        area (tuple): (upper_left_x, upper_left_y, bottom_right_x, bottom_right_y).
    """

    def is_active(g):
        g = g.str if isinstance(g, GridInfo) else str(g)
        return g != '--' and g != '++'

    locations = [loca for loca, grid in grids.items() if is_active(grid)]
    bottom_right = np.max(locations, axis=0)
    upper_left = np.min(locations, axis=0)
    return np.append(upper_left, bottom_right)


def camera_spawn_point(camera_list, sp_list):
    """
    Args:
        camera_list (list[tuple]): CampaignMap.camera_data
        sp_list (list[tuple]):

    Returns:
        list[tuple]: CampaignMap.camera_data_spawn_point
    """
    camera_sp = []
    camera_list = np.array(camera_list)
    for sp in sp_list:
        diff = np.sum(np.abs(camera_list - sp), axis=1)
        camera_sp.append(tuple(camera_list[np.argmin(diff)].tolist()))

    return list(set(camera_sp))


def random_direction(direction):
    """
    Choose a random direction from string. Missing axis will be random, and '' for all random.

    Args:
        direction (str): 'upper-left', 'upper-right', 'bottom-left',
        'bottom-right', or 'upper', 'bottom', 'left', 'right', etc.

    Returns:
        tuple(int): Such as (-1, 1) for bottom-left
    """
    direction = direction.lower()
    x = 1 if np.random.uniform() > 0.5 else -1
    y = 1 if np.random.uniform() > 0.5 else -1
    if 'left' in direction:
        x = -1
    elif 'right' in direction:
        x = 1
    if 'upper' in direction:
        y = -1
    elif 'bottom' in direction:
        y = 1
    return (x, y)


def match_movable(before, spawn, after, fleets, fleet_step=2):
    """
    Args:
        before (list(tuple)): List of location. Before and after are equivalent, you can reverse input.
                              Will match the previous element in `before` first.
        spawn (list(tuple)):
        after (list(tuple)):
        fleets (list(tuple)):
        fleet_step (int):

    Returns:
        list(tuple), list(tuple): Matched before, and after.

    Examples:
        > before = [(0, 2), (0, 0), (1, 0), (2, 4), (7, 19)]
        > after = [(7, 9), (0, 3), (0, 1), (1, 1), (2, 5)]
        > match_movable(before, after)
        ([(0, 2), (0, 0), (1, 0), (2, 4)], [(0, 3), (0, 1), (1, 1), (2, 5)])
    """
    base_weight = -10000
    encourage_weight = -100
    before_len = len(before)
    after_len = len(after)
    before = before + spawn
    after = after + fleets
    if not before or not after:
        return [], []
    y, x = len(before), len(after)
    distance = fleet_step - np.abs(np.asarray(before)[:, None] - np.asarray(after)).sum(axis=2)
    distance[distance < 0] = base_weight
    distance[before_len:, :] += encourage_weight
    distance[:, after_len:] += encourage_weight

    # Each source can stay unmatched. Real destinations can only be used once.
    weights = np.where(distance >= encourage_weight, distance, base_weight - 1)
    weights = np.pad(weights, ((0, 0), (0, y)), constant_values=base_weight)
    columns = np.minimum(np.arange(x + y), x)
    weights = weights * (x * y + 1) - columns
    rows, chosen = linear_sum_assignment(weights, maximize=True)
    # Penalize the chosen pairs to detect equal optima, treating dummy columns alike.
    same_pairs = columns == columns[chosen, None]
    _, alternate = linear_sum_assignment(weights * (y + 1) - same_pairs, maximize=True)
    if (not np.array_equal(columns[chosen], columns[alternate])
            and weights[rows, chosen].sum() == weights[rows, alternate].sum()):
        chosen = _match_movable_tied(distance, base_weight, encourage_weight)
    return ([b for b, j in zip(before, chosen) if j < x], [after[j] for j in chosen if j < x])


def _match_movable_tied(distance, base_weight, encourage_weight):
    # shortcut: retain legacy ordering for equal optima until tie-breaking is specified.
    y, x = distance.shape
    permutations = np.empty((1, 0), dtype=np.intp)
    for row in distance:
        allowed = np.append(np.flatnonzero(row >= encourage_weight), x)
        unused = np.ones((len(permutations), x + 1), dtype=bool)
        unused[np.arange(len(permutations))[:, None], permutations] = False
        unused[:, x] = True
        prefixes, columns = np.nonzero(unused[:, allowed])
        permutations = np.column_stack((permutations[prefixes], allowed[columns]))

    order = np.argsort(permutations.sum(axis=1))
    distance = np.pad(distance, ((0, 0), (0, 1)), constant_values=base_weight)
    scores = distance[np.arange(y), permutations].sum(axis=1)
    return permutations[order[np.argmax(scores[order])]]
