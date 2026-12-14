"""External data-provider adapters (OneMap, LTA DataMall).

Adapters never invent data: a missing credential raises ProviderNotConfigured and
a failed call raises ProviderError so the API can show an honest UNAVAILABLE state.
"""


class ProviderNotConfigured(Exception):
    """The provider needs credentials or configuration that are not set."""


class ProviderError(Exception):
    """The provider was configured but the request failed or returned unusable data."""
