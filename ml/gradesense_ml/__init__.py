"""Academia 360's local marking model."""
import os

# Transformers can swap in optimised layers from the `kernels` package. The models here are small and don't
# need them, and Windows Smart App Control may block that package's compiled files, so keep them off.
os.environ.setdefault("USE_HUB_KERNELS", "0")
