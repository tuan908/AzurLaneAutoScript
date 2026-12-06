import numpy as np
from numpy.typing import NDArray


def keep_widest_letter_group(image: NDArray[np.uint8], gap: int) -> NDArray[np.uint8]:
    """
    Keep one run of letters, such as a number, and paint stray marks around it white.

    Args:
        image: Black letters on white, from extract_letters(). Modified in place.
        gap: Letter columns further apart than this belong to different groups.

    Returns:
        The image with every group but the widest one painted white, the rightmost on a tie.
    """
    columns = np.flatnonzero((image < 128).any(axis=0))
    if len(columns) < 2:
        return image
    splits = np.flatnonzero(np.diff(columns) > gap)
    if not len(splits):
        return image
    starts = [int(columns[0])] + [int(columns[i + 1]) for i in splits]
    ends = [int(columns[i]) for i in splits] + [int(columns[-1])]
    keep = max(range(len(starts)), key=lambda i: (ends[i] - starts[i], i))
    image[:, : starts[keep]] = 255
    image[:, ends[keep] + 1 :] = 255
    return image
