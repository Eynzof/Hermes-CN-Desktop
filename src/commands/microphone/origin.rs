pub(super) const APP_ORIGIN: &str = concat!("http://", env!("DESKTOP_UI_SCHEME"), ".localhost");

pub(super) fn is_app_origin(origin: &str) -> bool {
    url::Url::parse(origin).is_ok_and(|url| {
        url.origin().ascii_serialization() == APP_ORIGIN
            && url.username().is_empty()
            && url.password().is_none()
            && url.path() == "/"
            && url.query().is_none()
            && url.fragment().is_none()
    })
}
