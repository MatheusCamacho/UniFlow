"""Add native Firebase notifications to the UniFlow Bubblewrap Android project."""

import argparse
import json
import re
from pathlib import Path
import shutil
from xml.etree import ElementTree as ET

PACKAGE = "com.matheuscamacho.uniflow"
ANDROID = "http://schemas.android.com/apk/res/android"
POST_NOTIFICATIONS = "android.permission.POST_NOTIFICATIONS"
FIREBASE_MESSAGING = "com.google.firebase:firebase-messaging:24.1.2"
HERE = Path(__file__).resolve().parent


def attr(name):
    return f"{{{ANDROID}}}{name}"


def firebase_values(config):
    project = config["project_info"]
    clients = [
        client for client in config["client"]
        if client["client_info"].get("android_client_info", {}).get("package_name") == PACKAGE
    ]
    if len(clients) != 1:
        raise ValueError(f"google-services.json precisa conter exatamente um cliente para {PACKAGE}.")
    client = clients[0]
    app_id = client["client_info"]["mobilesdk_app_id"]
    if not app_id.startswith(f"1:{project['project_number']}:android:"):
        raise ValueError("O ID do aplicativo não corresponde ao projeto Firebase.")
    return {
        "google_app_id": app_id,
        "gcm_defaultSenderId": project["project_number"],
        "google_api_key": client["api_key"][0]["current_key"],
        "project_id": project["project_id"],
    }


def append_component(application, tag, name, **attributes):
    if any(node.get(attr("name")) == name for node in application.findall(tag)):
        raise ValueError(f"{name} já está no manifesto. Use um diretório recém-gerado.")
    return ET.SubElement(application, tag, {attr("name"): name, **{attr(key): value for key, value in attributes.items()}})


def intent_filter(component, action, categories=()):
    intent = ET.SubElement(component, "intent-filter")
    ET.SubElement(intent, "action", {attr("name"): action})
    for category in categories:
        ET.SubElement(intent, "category", {attr("name"): category})
    return intent


def prepare(project, config):
    values = firebase_values(config)
    app = project / "app"
    gradle = app / "build.gradle"
    build = gradle.read_text()
    if not re.search(r"applicationId\s*(?:=\s*)?['\"]" + re.escape(PACKAGE) + r"['\"]", build):
        raise ValueError("O applicationId no Gradle não corresponde ao UniFlow.")
    source = app / "src/main"
    java = source / "java" / PACKAGE.replace(".", "/")
    launcher_file = java / "LauncherActivity.java"
    launcher = launcher_file.read_text()
    launcher, replacements = re.subn(
        r"\bextends\s+com\.google\.androidbrowserhelper\.trusted\.LauncherActivity\b",
        "extends NotificationPermissionLauncher",
        launcher,
    )
    if replacements != 1:
        raise ValueError("O LauncherActivity gerado não corresponde ao modelo Bubblewrap.")

    manifest_file = source / "AndroidManifest.xml"
    for _, namespace in ET.iterparse(manifest_file, events=["start-ns"]):
        ET.register_namespace(*namespace)
    manifest = ET.parse(manifest_file)
    root = manifest.getroot()
    application = root.find("application")
    if application is None:
        raise ValueError("O manifesto não contém uma aplicação.")
    if not any(node.get(attr("name")) == POST_NOTIFICATIONS for node in root.findall("uses-permission")):
        root.insert(0, ET.Element("uses-permission", {attr("name"): POST_NOTIFICATIONS}))
    activity = append_component(application, "activity", ".PushSetupActivity", exported="true", configChanges="orientation|screenSize")
    intent = intent_filter(activity, "android.intent.action.VIEW", ("android.intent.category.DEFAULT", "android.intent.category.BROWSABLE"))
    ET.SubElement(intent, "data", {attr("scheme"): "uniflow", attr("host"): "push"})
    service = append_component(application, "service", ".PushMessagingService", exported="false")
    intent_filter(service, "com.google.firebase.MESSAGING_EVENT")
    append_component(application, "service", ".PushTokenRefresh", exported="true", permission="android.permission.BIND_JOB_SERVICE")

    manifest.write(manifest_file, encoding="utf-8", xml_declaration=True)
    gradle.write_text(build + f"\n\ndependencies {{\n    implementation '{FIREBASE_MESSAGING}'\n}}\n")
    resources = source / "res"
    strings = ET.Element("resources")
    for key, value in values.items():
        ET.SubElement(strings, "string", name=key, translatable="false").text = value
    (resources / "values").mkdir(parents=True, exist_ok=True)
    ET.ElementTree(strings).write(resources / "values/uniflow_firebase.xml", encoding="utf-8", xml_declaration=True)
    drawable = resources / "drawable-nodpi"
    drawable.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(HERE.parent / "frontend/public/notification-badge.png", drawable / "uniflow_push_icon.png")
    launcher_file.write_text(launcher)
    for native_file in (HERE / "native-push").glob("*.java"):
        shutil.copyfile(native_file, java / native_file.name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("project", type=Path)
    parser.add_argument("google_services", type=Path)
    args = parser.parse_args()
    prepare(args.project, json.loads(args.google_services.read_text()))
