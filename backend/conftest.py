import os
import tempfile

# Keep test runs from writing into the real runtime data folder.
os.environ.setdefault("MOBILINK_DATA_DIR", tempfile.mkdtemp(prefix="mobilink-test-"))
os.environ.pop("ADMIN_API_TOKEN", None)
os.environ.pop("MOBILINK_ENV", None)
os.environ.pop("TRANSIT_PROVIDER", None)
