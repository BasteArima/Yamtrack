from django.urls import path

from . import views

app_name = "tierlists"
urlpatterns = [
    path("", views.home, name="home"),
    path("guest/", views.guest, name="guest"),
    path("guest/links/", views.manage_guests, name="guest_links"),
    path("guest/access/", views.guest_access, name="guest_access"),
    path("guest/search/", views.guest_search, name="guest_search"),
    path("guest/transfer/", views.transfer, name="transfer"),
    path("new/", views.create, name="create"),
    path("search/", views.search, name="search"),
    path("quick/", views.quick, name="quick"),
    path("poster/", views.poster, name="poster"),
    path("assets/", views.upload, name="upload"),
    path("assets/export/", views.export, name="export"),
    path("assets/<int:pk>/", views.upload, name="asset"),
    path("assets/<int:pk>/remove/", views.remove_asset, name="remove_asset"),
    path("assets/<int:pk>/image/", views.picture, name="picture"),
    path("assets/<int:pk>/boards/", views.dependencies, name="dependencies"),
    path("<int:pk>/", views.edit, name="edit"),
    path("<int:pk>/library/", views.refresh, name="library"),
    path("<int:pk>/save/", views.save, name="save"),
    path("<int:pk>/fork/", views.fork, name="fork"),
    path("<int:pk>/pick/", views.pick, name="pick"),
    path("<int:pk>/track/", views.track, name="track"),
    path("<int:pk>/delete/", views.delete, name="delete"),
    path("<int:pk>/share/", views.share, name="share"),
    path("s/<uuid:token>/", views.shared, name="shared"),
    path("s/<uuid:token>/compare/<int:pk>/", views.compare, name="compare"),
    path("s/<uuid:token>/image/<int:pk>/", views.shared_picture, name="shared_picture"),
    path("s/<uuid:token>/copy/", views.copy, name="copy"),
    path("s/<uuid:token>/revoke/", views.revoke, name="revoke"),
]
