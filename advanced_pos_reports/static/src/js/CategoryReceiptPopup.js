/** @odoo-module **/
import { useService } from "@web/core/utils/hooks";
import { Component } from "@odoo/owl";
import { Dialog } from "@web/core/dialog/dialog";
import { CategorySummaryReceipt } from "./CategoryReceipt";

    export class CategorySummaryReceiptScreen extends Component {

        static template = 'CategorySummaryReceiptScreen';
        static components = { Dialog };
        static props = {
            categories:{ type: Object },
            start_date:{ type: String },
            end_date:{ type: String },
            data:{ type: Object },
            close: "Cancel",
        }
        setup() {
            super.setup();
            this.printer = useService("printer");
        }
        async printSummary() {

            await this.printer.print(CategorySummaryReceipt , {data: this.props},
                        { webPrintFallback: true });
        }
    }
