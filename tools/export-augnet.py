"""Export just AugmentedNet's local-key inference path. Requires numpy and h5py.

Source: https://github.com/napulen/AugmentedNet/blob/main/AugmentedNet.hdf5
MIT, copyright (c) 2021 Néstor Nápoles López. See web/AugmentedNet-LICENSE.txt.
Run python tools/export-augnet.py path/to/AugmentedNet.hdf5
"""
from pathlib import Path
import hashlib
import json
import sys

import h5py
import numpy as np

source = Path(sys.argv[1])
if hashlib.sha256(source.read_bytes()).hexdigest() != 'a4e410e75d72fa270163c3585e5a9651668dbcec9b459f803e0e14ba51aed78b':
    raise ValueError('Model changed. Check topology, vocabularies and regression outputs first.')
blocks = []


def write(*arrays):
    for a in arrays:
        blocks.append(a.astype('<f4').tobytes())


def name(prefix, i):
    return f'{prefix}_{i}' if i else prefix


def weights(layer):
    g = model['model_weights'][layer]
    return [g[w][()] for w in g.attrs['weight_names']]


with h5py.File(source, 'r') as model:
    config = json.loads(model.attrs['model_config'])['config']['layers']
    for i in range(22):
        bn = name('batch_normalization', i)
        eps = next(l['config']['epsilon'] for l in config if l['name'] == bn)
        gamma, beta, mean, var = weights(bn)
        scale = gamma / np.sqrt(var + eps)
        offset = beta - scale * mean
        if i < 20:
            # Fuse batch normalization into the affine transform before ReLU.
            w, b = weights(name('conv1d', i) if i < 18 else name('dense', i-18))
            write((w * scale).reshape(-1, len(b)).T, b * scale + offset)
        else:
            params = weights(name('bidirectional', i-20))
            for w, r, b in (params[:3], params[3:]):
                write(w.T, r.T, b)
            write(scale, offset)
    w, b = weights('LocalKey38')
    write(w.T, b)

data = b''.join(blocks)
dest = Path(__file__).resolve().parents[1] / 'web' / 'augnet-key.bin'
dest.write_bytes(data)
print(len(data), hashlib.sha256(data).hexdigest())
