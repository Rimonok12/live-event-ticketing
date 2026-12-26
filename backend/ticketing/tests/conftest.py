import pytest

from ticketing import clock
from ticketing.management.commands.seed_demo import build_appendix_a_event
from ticketing.models import User


@pytest.fixture
def organizer(db):
    u = User.objects.create_user(email="org-test@demo.local", password="pw", role=User.Role.ORGANIZER)
    return u


@pytest.fixture
def customer(db):
    return User.objects.create_user(email="cust1@demo.local", password="pw", role=User.Role.CUSTOMER)


@pytest.fixture
def customer2(db):
    return User.objects.create_user(email="cust2@demo.local", password="pw", role=User.Role.CUSTOMER)


@pytest.fixture
def concert(organizer):
    return build_appendix_a_event(organizer, slug="test-concert", seed_b=False)


@pytest.fixture(autouse=True)
def reset_server_clock():
    clock.set_clock(None)
    yield
    clock.set_clock(None)
