import SwiftUI
import UniformTypeIdentifiers

/// Ein Raum: Grundriss, Lasermaße eintragen, an den Raumplaner schicken.
struct RoomDetail: View {
    enum Field: Hashable {
        enum Part: Hashable { case offset, width, height, sill, depth }
        case wall(Int), diagonal, height, opening(Int, Part), projection(Int, Part)
    }

    @Environment(RoomStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @State var record: ScanRecord
    let onDelete: (ScanRecord) -> Void
    @FocusState private var focus: Field?
    @State private var deletingCloud = false
    @State private var cloud: (url: URL, bytes: Int)?
    @State private var searching = false
    @State private var gaps: [PhotoSurface]?

    var body: some View {
        let plan = record.adjusted, scanned = record.measured.corners.wallLengths, lengths = plan.corners.wallLengths
        let next = plan.nextWall(record.measurements), diagonal = record.measured.corners.controlDiagonal
        let checking = focus == .diagonal || (focus == nil && next == nil && record.measurements.diagonal == nil)

        VStack(spacing: 0) {
            PlanView(plan: plan, projections: record.chosenProjections(plan), doubled: doubled, wall: focusedWall ?? (focus == nil ? next : nil), diagonal: checking ? diagonal : nil)
                .frame(height: focus == nil ? 280 : 190)
            ScrollViewReader { list in
                guide(plan, next: next, canCheck: diagonal != nil && record.measurements.diagonal == nil) { advance(list) }
                Form {
                    if !plan.warnings.isEmpty || !record.notes.isEmpty {
                        Section("Bitte prüfen") {
                            ForEach(plan.warnings, id: \.self) { Text($0).foregroundStyle(.red) }
                            ForEach(record.notes, id: \.self) { Text($0) }
                        }
                    }

                    if searching { Section { ProgressView("Die Punktwolke wird ausgewertet").frame(maxWidth: .infinity) } }
                    Section {
                        NavigationLink { PhotosView(record: $record) } label: { LabeledContent("Fotos", value: "\(record.photos?.count ?? 0)") }
                    } header: { Text("Oberflächen") } footer: {
                        Text(photoStatus + "Die Fotos zeigen im Raumplaner, wie Boden, Wände, Türen und Fenster aussehen. Sie bleiben auf dem iPhone, bis du den Raum teilst.")
                    }

                    Section {
                        ForEach(plan.corners.indices, id: \.self) { i in
                            MeasureRow(title: "Wand \(i + 1)", detail: detail(value: lengths[i], scan: scanned[i], uncertainty: plan.uncertainty[i]), value: $record.measurements.walls[i], focus: $focus, field: .wall(i))
                        }
                        if let d = diagonal {
                            MeasureRow(title: "Diagonale", detail: "\(meters((plan.corners[d.from] - plan.corners[d.to]).length)), im Grundriss gestrichelt", value: Binding {
                                record.measurements.diagonal?.length
                            } set: { record.measurements.diagonal = $0.map { .init(from: d.from, to: d.to, length: $0) } }, focus: $focus, field: .diagonal)
                        }
                        MeasureRow(title: "Raumhöhe", detail: "Scan \(meters(record.measured.height))", value: $record.measurements.height, focus: $focus, field: .height)
                    } header: { Text("Lasermaße in Metern") } footer: {
                        Text("Von Ecke zu Ecke messen, dicht an der Wand entlang und über den Möbeln. Das Lasergerät muss ab seiner Hinterkante messen.")
                    }

                    ForEach(Array(plan.openings.enumerated()), id: \.offset) { k, o in
                        Section("\(o.kind.title) in Wand \(o.wall + 1)") {
                            MeasureRow(title: "Abstand links", detail: meters(o.offset), value: opening(k, \.offset), allowsZero: true, focus: $focus, field: .opening(k, .offset))
                            MeasureRow(title: "Breite", detail: meters(o.width), value: opening(k, \.width), focus: $focus, field: .opening(k, .width))
                            MeasureRow(title: "Höhe", detail: meters(o.height), value: opening(k, \.height), focus: $focus, field: .opening(k, .height))
                            if o.kind == .window { MeasureRow(title: "Brüstung", detail: meters(o.sill), value: opening(k, \.sill), allowsZero: true, focus: $focus, field: .opening(k, .sill)) }
                        }
                    }

                                        ForEach(Array((record.projections ?? []).enumerated()), id: \.offset) { k, p in
                        let s = p.size(wallLength: lengths[p.wall])
                        Section {
                            Toggle("In den Raumplaner übernehmen", isOn: Binding { !(record.projections?[k].ignored ?? true) } set: { record.projections?[k].ignored = !$0 })
                            if !p.ignored {
                                if !p.flushLeft && !p.flushRight { MeasureRow(title: "Abstand links", detail: meters(s.offset), value: projection(k, \.offset), allowsZero: true, focus: $focus, field: .projection(k, .offset)) }
                                if !(p.flushLeft && p.flushRight) { MeasureRow(title: "Breite", detail: meters(s.width), value: projection(k, \.width), focus: $focus, field: .projection(k, .width)) }
                                MeasureRow(title: "Tiefe", detail: meters(s.depth), value: projection(k, \.depth), focus: $focus, field: .projection(k, .depth))
                                MeasureRow(title: "Höhe", detail: meters(s.height), value: projection(k, \.height), focus: $focus, field: .projection(k, .height))
                            }
                        } header: { Text("Vorsprung an Wand \(p.wall + 1)") } footer: {
                            Text("Aus der Punktwolke, auf etwa 2 cm genau. Ist es ein Möbel, schalte den Vorsprung aus.")
                        }
                    }

                    Section("Raum") { TextField("Name", text: $record.name) }

                    if let cloud {
                        Section {
                            LabeledContent("Größe", value: CloudFile.size(cloud.bytes))
                            debugLink
                            Button("Punktwolke löschen", role: .destructive) { deletingCloud = true }
                        } header: { Text("Punktwolke") } footer: {
                            Text("Alle Messpunkte des LiDAR. Wände und Vorsprünge sind daraus schon bestimmt und bleiben nach dem Löschen erhalten." + (record.survey?.aligned == false ? " Diese Aufnahme stammt aus einer früheren Version der App. Ein neuer Scan rechnet auch die Verschiebung beim Gehen heraus." : ""))
                        }
                    } else {
                        Section { debugLink }
                    }
                }
                .scrollDismissesKeyboard(.interactively)
            }
        }
        .navigationTitle(record.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .primaryAction) {
                // Erst das Eingabefeld verlassen, damit der letzte Wert mitgeht.
                if focus == nil {
                    Button("Raum löschen", systemImage: "trash", role: .destructive) { onDelete(record) }
                    shareLink
                } else { Button("Fertig") { focus = nil } }
            }
        }
        .onAppear { cloud = store.cloud(of: record) }
        .task { await evaluateCloud() }
        .task(id: record.photos) { gaps = await record.photoGaps() }
        .confirmationDialog("Punktwolke löschen?", isPresented: $deletingCloud, titleVisibility: .visible) {
            Button("Löschen", role: .destructive) { store.deleteCloud(of: record); cloud = store.cloud(of: record) }
        } message: { Text("Grundriss und Lasermaße bleiben erhalten.") }
        .onChange(of: record) { store.update(record) }
        .onChange(of: scenePhase) { if scenePhase != .active { focus = nil } }
    }

    /// Nächster Schritt, immer sichtbar unter dem Grundriss.
    private func guide(_ plan: AdjustedPlan, next: Int?, canCheck: Bool, action: @escaping () -> Void) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if focus != nil {
                Button("Weiter", action: action).frame(maxWidth: .infinity, alignment: .trailing)
            } else {
                Text(next != nil
                    ? "Orange Wände sind noch ungenauer als 1 cm. Die blaue bringt am meisten." + (doubled.isEmpty ? "" : " Gestrichelte sind doppelt erfasst.")
                    : plan.square ? "Alle Wände sind auf 1 cm genau bestimmt, sofern die Ecken rechtwinklig sind." : "Alle Wände sind auf 1 cm genau bestimmt. Die Ecken sind nicht ganz rechtwinklig.")
                    .font(.subheadline).foregroundStyle(.secondary)
                if let next { Button("Wand \(next + 1) nachmessen", action: action) } else if canCheck { Button("Zur Kontrolle die Diagonale messen", action: action) }
            }
        }
        .buttonStyle(.bordered)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal).padding(.bottom, 12)
    }

    /// Übernimmt das offene Feld und springt zum Maß, das jetzt am meisten bringt.
    private func advance(_ list: ScrollViewProxy) {
        focus = nil
        Task {
            // Erst nach dem Verlassen des Felds steht der neue Wert im Raum.
            try? await Task.sleep(for: .milliseconds(100))
            let m = record.measurements, target: Field
            if let next = record.adjusted.nextWall(m) { target = .wall(next) }
            else if m.diagonal == nil, record.measured.corners.controlDiagonal != nil { target = .diagonal }
            else if m.height == nil { target = .height }
            else { return }
            // Zeilen außerhalb des Bildschirms gibt es noch nicht, sie lassen sich erst nach dem Scrollen bearbeiten.
            list.scrollTo(target, anchor: .center)
            try? await Task.sleep(for: .milliseconds(100))
            focus = target
        }
    }

    private var photoStatus: String {
        guard let gaps, record.photos?.isEmpty == false else { return "" }
        return gaps.isEmpty ? "Alle Flächen sind zu sehen. " : "Zu wenig zu sehen: \(record.titles(of: gaps)). "
    }

    private var focusedWall: Int? {
        switch focus {
        case let .wall(i): i
        case let .opening(k, _): record.measured.openings[k].wall
        case let .projection(k, _): record.projections?[k].wall
        default: nil
        }
    }

    private var shareLink: some View {
        // Mit Fotos sind es einige Megabyte, deshalb entsteht die Datei erst beim Teilen.
        let record = record, store = store
        let file = SharedFile(name: "\(ScanFile(record).fileName).\(ScanPackage.fileExtension)", content: .package { try ScanPackage.data(record) { try Data(contentsOf: store.file(of: $0, in: record)) } })
        return ShareLink("An den Raumplaner", item: file, preview: SharePreview(record.name))
    }

    /// Was RoomPlan und LiDAR geliefert haben, vor der eigenen Rechnung. Der Raumplaner braucht es nicht.
    private var debugLink: some View {
        let name = ScanFile(record).fileName
        var files = [SharedFile(name: "\(name).rohdaten.json", content: .data((try? JSONEncoder().encode(record.raw)) ?? Data()))]
        if let cloud { files.append(SharedFile(name: "\(name).ply", content: .file(cloud.url))) }
        return ShareLink("Daten zur Fehlersuche teilen", items: files) { SharePreview($0.name) }
    }

    private func detail(value: Double, scan: Double, uncertainty: Double) -> String {
        uncertainty <= AdjustedPlan.goal ? "\(meters(value, digits: 3)), Scan \(meters(scan))" : "\(meters(value)), etwa ±\(Int((uncertainty * 100).rounded(.up))) cm"
    }

    /// Wertet die Punktwolke einmal je Raum aus, auch bei Räumen aus früheren Versionen der App.
    private func evaluateCloud() async {
        let raw = record.raw, needsProjections = record.projections == nil, needsSurvey = record.survey == nil
        guard needsProjections || needsSurvey, !searching, let url = store.cloud(of: record)?.url else { return }
        searching = true
        let (found, survey) = await Task.detached(priority: .userInitiated) { () -> ([Projection], Survey?) in
            guard let data = try? Data(contentsOf: url), let points = PointCloud.read(ply: data) else { return ([], nil) }
            return (needsProjections ? (try? Projection.find(in: points, scan: raw)) ?? [] : [],
                    needsSurvey ? try? Survey(points: points, raw: raw, aligned: PointCloud.isAligned(ply: data)) : nil)
        }.value
        if needsProjections { record.projections = found }
        if needsSurvey { record.survey = survey }
        searching = false
    }

    private var doubled: Set<Int> { Set(record.survey?.doubled(record.measurements) ?? []) }

    private func projection(_ k: Int, _ part: WritableKeyPath<Projection.Laser, Double?>) -> Binding<Double?> {
        Binding { record.projections?[k].laser[keyPath: part] } set: { record.projections?[k].laser[keyPath: part] = $0 }
    }

    private func opening(_ k: Int, _ part: WritableKeyPath<Measurements.Opening, Double?>) -> Binding<Double?> {
        Binding { record.measurements.openings[k]?[keyPath: part] } set: { record.measurements.openings[k, default: .init()][keyPath: part] = $0 }
    }
}

/// Zeile mit Eingabefeld. Der Wert gilt, sobald das Feld verlassen wird.
private struct MeasureRow: View {
    let title: String, detail: String
    @Binding var value: Double?
    var allowsZero = false
    var focus: FocusState<RoomDetail.Field?>.Binding
    let field: RoomDetail.Field
    @State private var text = ""
    @State private var invalid = false

    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                Text(invalid ? "Bitte eine Zahl in Metern eingeben, z. B. 4,125" : detail).font(.subheadline).foregroundStyle(invalid ? .red : .secondary)
            }
            Spacer()
            TextField("Laser", text: $text)
                .keyboardType(.decimalPad).multilineTextAlignment(.trailing).monospacedDigit().frame(width: 90)
                .focused(focus, equals: field)
                .accessibilityLabel("\(title), Lasermaß in Metern")
        }
        .id(field)
        .contentShape(.rect)
        .onTapGesture { focus.wrappedValue = field }
        .onAppear { text = shown }
        .onDisappear(perform: commit)
        .onChange(of: focus.wrappedValue) { old, new in if old == field, new != field { commit() } }
    }

    private var shown: String {
        value.map { v in
            let s = decimal(v, digits: 4)
            // Millimeter immer zeigen, Zehntel nur, wenn es welche gibt.
            return s.hasSuffix("0") ? String(s.dropLast()) : s
        } ?? ""
    }

    private func commit() {
        guard text != shown else { return }
        let typed = text.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: ",", with: ".")
        if typed.isEmpty { value = nil; invalid = false; return }
        guard let v = Double(typed), v.isFinite, v < 100, allowsZero ? v >= 0 : v >= 0.02 else { invalid = true; return }
        invalid = false
        value = v
        text = shown
    }
}

/// Datei, die beim Teilen ihren Namen behält.
struct SharedFile: Transferable {
    enum Content { case data(Data), file(URL), package(() throws -> Data) }
    let name: String, content: Content

    private static let folder = URL.temporaryDirectory.appending(path: "teilen")

    /// Entfernt die Kopien früherer Weitergaben.
    static func clear() { try? FileManager.default.removeItem(at: folder) }

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(exportedContentType: .json) { try $0.export() }.exportingCondition { $0.name.hasSuffix(".json") }
        FileRepresentation(exportedContentType: .data) { try $0.export() }.exportingCondition { !$0.name.hasSuffix(".json") }
    }

    private func export() throws -> SentTransferredFile {
        let folder = Self.folder.appending(path: UUID().uuidString), url = folder.appending(path: name)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        switch content {
        case let .data(data): try data.write(to: url)
        case let .package(build): try build().write(to: url)
        // Auf APFS belegt die Kopie keinen zusätzlichen Speicher.
        case let .file(source): try FileManager.default.copyItem(at: source, to: url)
        }
        return SentTransferredFile(url)
    }
}
